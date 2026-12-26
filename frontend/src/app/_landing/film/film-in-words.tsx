import { CHAPTERS } from "./chapters";

/** The film's story as text, for anyone who would rather read, or cannot see it. */
export function FilmInWords() {
  return (
    <details className="ql-words" data-ui-bridge-id="landing-film-in-words">
      <summary className="ql-linklike">Read the film instead</summary>
      <ol>
        {CHAPTERS.map((chapter) => (
          <li key={chapter.id}>
            <h3>
              {chapter.title} <span>{chapter.day}</span>
            </h3>
            <p>{chapter.text}</p>
          </li>
        ))}
      </ol>
    </details>
  );
}
