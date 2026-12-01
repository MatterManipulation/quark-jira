// The sign for going to the site in the browser: a box with an arrow out of
// it, as Lucide draws "external link", on Matter's grid.
import { IconFrame } from "@matter/ui";

export function OpenOutside({ className }: { className?: string }) {
  return (
    <IconFrame {...(className === undefined ? {} : { className })}>
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </IconFrame>
  );
}
