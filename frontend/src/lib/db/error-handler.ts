/**
 * Database Error Handler
 *
 * Provides unified error handling, recovery, and retry logic for IndexedDB operations.
 */

import { projectLogger } from "@/lib/project-logger";

/**
 * Known IndexedDB error types
 */
export enum DBErrorType {
  /** Connection failed or closed */
  CONNECTION_ERROR = "CONNECTION_ERROR",
  /** Transaction aborted */
  TRANSACTION_ABORTED = "TRANSACTION_ABORTED",
  /** Constraint violation (e.g., duplicate key) */
  CONSTRAINT_ERROR = "CONSTRAINT_ERROR",
  /** Data error (e.g., invalid data) */
  DATA_ERROR = "DATA_ERROR",
  /** Quota exceeded */
  QUOTA_EXCEEDED = "QUOTA_EXCEEDED",
  /** Version error (upgrade blocked) */
  VERSION_ERROR = "VERSION_ERROR",
  /** Operation not allowed */
  NOT_ALLOWED = "NOT_ALLOWED",
  /** The browser cannot read its storage */
  STORAGE_CORRUPTED = "STORAGE_CORRUPTED",
  /** Unknown error */
  UNKNOWN = "UNKNOWN",
}

/**
 * Structured database error
 */
export class DBError extends Error {
  readonly type: DBErrorType;
  readonly operation: string;
  readonly storeName?: string;
  readonly originalError?: Error;
  readonly retryable: boolean;

  constructor(
    type: DBErrorType,
    message: string,
    options: {
      operation: string;
      storeName?: string;
      originalError?: Error;
      retryable?: boolean;
    }
  ) {
    super(message);
    this.name = "DBError";
    this.type = type;
    this.operation = options.operation;
    this.storeName = options.storeName;
    this.originalError = options.originalError;
    this.retryable = options.retryable ?? this.isRetryable(type);
  }

  private isRetryable(type: DBErrorType): boolean {
    switch (type) {
      case DBErrorType.CONNECTION_ERROR:
      case DBErrorType.TRANSACTION_ABORTED:
        return true;
      case DBErrorType.CONSTRAINT_ERROR:
      case DBErrorType.DATA_ERROR:
      case DBErrorType.QUOTA_EXCEEDED:
      case DBErrorType.VERSION_ERROR:
      case DBErrorType.NOT_ALLOWED:
      case DBErrorType.STORAGE_CORRUPTED:
        return false;
      default:
        return false;
    }
  }
}

/**
 * Classify an error into a DBErrorType
 */
export function classifyError(error: unknown): DBErrorType {
  if (!(error instanceof Error)) {
    return DBErrorType.UNKNOWN;
  }

  const message = error.message.toLowerCase();
  const name = error.name.toLowerCase();

  // Storage corruption errors - check first as they're specific
  // "Internal error opening backing store" indicates corrupted IndexedDB
  if (
    message.includes("internal error") ||
    message.includes("backing store") ||
    message.includes("corrupted") ||
    message.includes("leveldb")
  ) {
    return DBErrorType.STORAGE_CORRUPTED;
  }

  // Connection errors
  if (
    message.includes("connection") ||
    message.includes("closed") ||
    message.includes("not available")
  ) {
    return DBErrorType.CONNECTION_ERROR;
  }

  // Transaction errors
  if (
    name === "transactioninactiveerror" ||
    message.includes("transaction") ||
    message.includes("aborted")
  ) {
    return DBErrorType.TRANSACTION_ABORTED;
  }

  // Constraint errors
  if (
    name === "constrainterror" ||
    message.includes("constraint") ||
    message.includes("duplicate") ||
    message.includes("already exists")
  ) {
    return DBErrorType.CONSTRAINT_ERROR;
  }

  // Data errors
  if (name === "dataerror" || message.includes("data")) {
    return DBErrorType.DATA_ERROR;
  }

  // Quota errors
  if (
    name === "quotaexceedederror" ||
    message.includes("quota") ||
    message.includes("storage")
  ) {
    return DBErrorType.QUOTA_EXCEEDED;
  }

  // Version errors
  if (name === "versionerror" || message.includes("version")) {
    return DBErrorType.VERSION_ERROR;
  }

  // Not allowed errors
  if (
    name === "notallowederror" ||
    message.includes("not allowed") ||
    message.includes("permission")
  ) {
    return DBErrorType.NOT_ALLOWED;
  }

  return DBErrorType.UNKNOWN;
}

/**
 * Wrap an error in a DBError
 */
export function wrapError(
  error: unknown,
  operation: string,
  storeName?: string
): DBError {
  const originalError =
    error instanceof Error ? error : new Error(String(error));
  const type = classifyError(originalError);

  return new DBError(type, originalError.message, {
    operation,
    storeName,
    originalError,
  });
}

/**
 * Retry configuration
 */
export interface RetryConfig {
  /** Maximum number of retries */
  maxRetries: number;
  /** Base delay between retries (ms) */
  baseDelay: number;
  /** Maximum delay between retries (ms) */
  maxDelay: number;
  /** Whether to use exponential backoff */
  exponentialBackoff: boolean;
  /** Jitter factor (0-1) to add randomness to delays */
  jitter: number;
}

const DEFAULT_RETRY_CONFIG: RetryConfig = {
  maxRetries: 3,
  baseDelay: 100,
  maxDelay: 5000,
  exponentialBackoff: true,
  jitter: 0.1,
};

/**
 * Calculate delay for a retry attempt
 */
function calculateRetryDelay(attempt: number, config: RetryConfig): number {
  let delay = config.baseDelay;

  if (config.exponentialBackoff) {
    delay = config.baseDelay * Math.pow(2, attempt);
  }

  delay = Math.min(delay, config.maxDelay);

  if (config.jitter > 0) {
    const jitterAmount = delay * config.jitter;
    delay += Math.random() * jitterAmount - jitterAmount / 2;
  }

  return Math.max(0, delay);
}

/**
 * Execute a database operation with retry logic
 */
export async function withRetry<T>(
  operation: () => Promise<T>,
  options: {
    operationName: string;
    storeName?: string;
    retryConfig?: Partial<RetryConfig>;
    onRetry?: (attempt: number, error: DBError) => void;
  }
): Promise<T> {
  const config = { ...DEFAULT_RETRY_CONFIG, ...options.retryConfig };
  let lastError: DBError | null = null;

  for (let attempt = 0; attempt <= config.maxRetries; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = wrapError(error, options.operationName, options.storeName);

      // Don't retry non-retryable errors
      if (!lastError.retryable) {
        projectLogger.error("DBErrorHandler", "Non-retryable error", {
          operation: options.operationName,
          store: options.storeName,
          errorType: lastError.type,
          error: lastError.message,
        });
        throw lastError;
      }

      // Don't retry if we've exhausted attempts
      if (attempt >= config.maxRetries) {
        projectLogger.error("DBErrorHandler", "Max retries exceeded", {
          operation: options.operationName,
          store: options.storeName,
          attempts: attempt + 1,
          error: lastError.message,
        });
        throw lastError;
      }

      // Calculate delay and wait
      const delay = calculateRetryDelay(attempt, config);

      projectLogger.warn("DBErrorHandler", "Retrying operation", {
        operation: options.operationName,
        store: options.storeName,
        attempt: attempt + 1,
        maxRetries: config.maxRetries,
        delay,
        errorType: lastError.type,
      });

      // Notify caller of retry
      if (options.onRetry) {
        options.onRetry(attempt + 1, lastError);
      }

      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  // Should never reach here, but TypeScript needs this
  throw lastError ?? new Error("Unknown error in withRetry");
}

/**
 * What a user can do about damaged storage. Never to clear the site's data: it
 * also holds the only copy of work that is not saved on the server yet.
 */
export const STORAGE_ADVICE =
  "Free up disk space and restart the browser. Do not clear this site's data: work that is not saved yet would be lost.";

/**
 * Handle quota exceeded errors with cleanup suggestions
 */
export async function handleQuotaExceeded(
  dbName: string,
  operation: string
): Promise<void> {
  projectLogger.error("DBErrorHandler", "Storage quota exceeded", {
    database: dbName,
    operation,
  });

  // Suggest cleanup actions
  const suggestions = [
    "Free up disk space on this computer",
    "Keep this tab open until your changes are saved",
    "Do not clear this site's data: work that is not saved yet would be lost",
  ];

  projectLogger.info("DBErrorHandler", "Quota recovery suggestions", {
    suggestions,
  });

  // Could emit an event for UI to show a warning
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("db-quota-exceeded", {
        detail: { database: dbName, suggestions },
      })
    );
  }
}

/**
 * Databases that can hold work which exists nowhere else. Damage must not cost
 * the user that work: it may be readable again later, so no recovery deletes
 * them. The browse rows are among them, because rows from before the local
 * copies can be all that is left of an edit (`lib/sync/unowned-work.ts`).
 */
const HOLDS_USER_WORK: ReadonlySet<string> = new Set([
  "qontinui-project-db",
  "qontinui-screenshots-db",
  "qontinui-local-copies-db",
  "qontinui-dropped-versions-db",
  // Uploads and deletions the server has not been told about yet.
  "qontinui-sync-queue-db",
]);

/**
 * Handle storage corruption errors
 *
 * This is typically caused by disk full conditions or browser crashes during
 * IndexedDB operations. The only recovery is to delete the corrupted database,
 * so it is done only where everything in it can be fetched again.
 */
export async function handleStorageCorruption(
  dbName: string,
  operation: string
): Promise<boolean> {
  if (HOLDS_USER_WORK.has(dbName)) {
    projectLogger.error("DBErrorHandler", "Damaged, and left as it is", {
      database: dbName,
      operation,
    });
    return false;
  }

  projectLogger.error("DBErrorHandler", "Storage corruption detected", {
    database: dbName,
    operation,
  });

  // Emit event for UI to show a warning
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("db-storage-corrupted", {
        detail: {
          database: dbName,
          message:
            "Browser storage is corrupted. This may have been caused by running out of disk space. Attempting automatic recovery...",
        },
      })
    );
  }

  // Attempt to delete and recreate the corrupted database
  try {
    projectLogger.info("DBErrorHandler", "Attempting database deletion", {
      database: dbName,
    });

    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(dbName);
      request.onsuccess = () => {
        projectLogger.info("DBErrorHandler", "Database deleted successfully", {
          database: dbName,
        });
        resolve();
      };
      request.onerror = () => {
        projectLogger.error("DBErrorHandler", "Failed to delete database", {
          database: dbName,
          error: request.error?.message,
        });
        reject(request.error);
      };
      request.onblocked = () => {
        projectLogger.warn("DBErrorHandler", "Database deletion blocked", {
          database: dbName,
        });
        // Continue waiting - it may unblock
      };
    });

    // Emit success event
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("db-storage-recovered", {
          detail: {
            database: dbName,
            message:
              "Storage recovered. Please refresh the page to reload your data.",
          },
        })
      );
    }

    return true;
  } catch (deleteError) {
    projectLogger.error("DBErrorHandler", "Recovery failed", {
      database: dbName,
      error:
        deleteError instanceof Error
          ? deleteError.message
          : String(deleteError),
    });

    // Emit failure event with manual instructions
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("db-storage-recovery-failed", {
          detail: {
            database: dbName,
            message: `Automatic recovery failed. ${STORAGE_ADVICE}`,
          },
        })
      );
    }

    return false;
  }
}

/**
 * Recover from connection errors by reconnecting
 */
export async function recoverConnection(
  getConnection: () => Promise<IDBDatabase>,
  maxAttempts: number = 3
): Promise<IDBDatabase | null> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const db = await getConnection();
      projectLogger.info("DBErrorHandler", "Connection recovered", {
        attempt,
      });
      return db;
    } catch (error) {
      projectLogger.warn("DBErrorHandler", "Recovery attempt failed", {
        attempt,
        maxAttempts,
        error: error instanceof Error ? error.message : String(error),
      });

      if (attempt < maxAttempts) {
        await new Promise((resolve) =>
          setTimeout(
            resolve,
            calculateRetryDelay(attempt, DEFAULT_RETRY_CONFIG)
          )
        );
      }
    }
  }

  projectLogger.error("DBErrorHandler", "Connection recovery failed");
  return null;
}
