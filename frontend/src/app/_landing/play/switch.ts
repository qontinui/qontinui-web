/**
 * Whether the game is on the site. `PLAY_GAME_OFF=1` in the server's environment takes `/play` and the
 * landing page's link to it away. Read on the server, for each visit. A new value takes effect with the
 * next deployment on a host that fixes its environment per deployment, and with a restart elsewhere. Who
 * has the game open already can finish it, because it runs in the browser.
 */
export const playIsOn = () => process.env.PLAY_GAME_OFF !== "1";
