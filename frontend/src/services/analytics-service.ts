import type { components } from "@/lib/api-client/generated-types";
import { HttpClient } from "./http-client";
import { ApiConfig } from "./api-config";

export type UsageSummary = components["schemas"]["UsageSummary"];

export class AnalyticsService {
  private httpClient: HttpClient;
  private apiUrl: string;

  constructor(httpClient: HttpClient) {
    this.httpClient = httpClient;
    this.apiUrl = ApiConfig.API_BASE_URL;
  }

  async getUsageSummary(): Promise<UsageSummary> {
    const response = await this.httpClient.fetch(
      `${this.apiUrl}/api/v1/analytics/usage`
    );
    if (!response.ok) {
      throw new Error("Failed to get usage summary");
    }
    return response.json();
  }
}
