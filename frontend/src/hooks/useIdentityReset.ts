import { useState } from "react";

/**
 * Run a reset callback once when the supplied identity changes between
 * renders, using the render-phase state adjustment pattern.
 */
export function useIdentityReset(identity: string, reset: () => void): void {
  const [renderedIdentity, setRenderedIdentity] = useState(identity);
  if (renderedIdentity !== identity) {
    setRenderedIdentity(identity);
    reset();
  }
}
