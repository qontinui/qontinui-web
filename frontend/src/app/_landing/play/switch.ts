/**
 * Whether the game is on the site. `PLAY_GAME_OFF=1` in the server's environment takes `/play` and the
 * landing page's link to it away. Read at every request, and only on the server: both pages are rendered
 * for each visit. Who has the game open already can finish it, because it runs in the browser.
 */
export const playIsOn = () => process.env.PLAY_GAME_OFF !== "1";
