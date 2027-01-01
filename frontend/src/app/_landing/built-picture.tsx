import { getImageProps } from "next/image";

/** A built product's screen. On a phone that is a picture of its own, in which the words can still be read. */
export function BuiltPicture({
  wide,
  phone,
  alt = "",
}: {
  wide: string;
  phone: string;
  /** Left out where the words beside the picture say what it shows. */
  alt?: string;
}) {
  const sizes = "(max-width: 640px) 100vw, (max-width: 1760px) 47vw, 812px";
  const { srcSet } = getImageProps({
    src: phone,
    fill: true,
    sizes,
    alt: "",
  }).props;
  const picture = getImageProps({
    src: wide,
    width: 1600,
    height: 1000,
    sizes,
    alt: "",
    loading: "lazy",
  }).props;
  return (
    <picture className="ql-built-picture">
      <source media="(max-width: 640px)" srcSet={srcSet} sizes={sizes} />
      <img {...picture} alt={alt} />
    </picture>
  );
}
