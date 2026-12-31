// Only bundled photos have variants. Never rewrite uploaded URLs or infer remote capabilities.
const photos = import.meta.glob<string>('../assets/catalog/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
});

const sizes = {
  hero: '(max-width: 639px) 100vw, 56vw',
  detail: '(max-width: 767px) 100vw, min(48vw, 720px)',
  card: '(max-width: 639px) 100vw, 360px',
  grid: '(max-width: 860px) 50vw, 328px',
};

export function setCatalogPhoto(
  img: HTMLImageElement,
  src: string,
  slot: keyof typeof sizes,
  onFailure?: () => void,
): void {
  const name = /^\/img\/products\/([\w-]+)\.jpg$/.exec(src)?.[1];
  const small = name && photos[`../assets/catalog/${name}-480.webp`];
  const large = name && photos[`../assets/catalog/${name}-1024.webp`];
  if (small && large) {
    img.sizes = sizes[slot];
    img.srcset = `${small} 480w, ${large} 1024w`;
    // Removing srcset lets the browser retry the original before the existing illustration fallback.
    img.addEventListener(
      'error',
      () => {
        if (onFailure) img.addEventListener('error', onFailure, { once: true });
        img.removeAttribute('srcset');
        img.removeAttribute('sizes');
      },
      { once: true },
    );
  } else if (onFailure) {
    img.addEventListener('error', onFailure, { once: true });
  }
  img.src = src;
}
