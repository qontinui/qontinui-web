import { useEffect, useState } from "react";

/**
 * False in the server's HTML and until the page's script runs. What needs the script stays off until
 * then. Pressed earlier, a button would do nothing, and a form's button would make the browser submit
 * the form by itself, which loses the visitor's words or puts them into the address.
 */
export function useReady(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return ready;
}
