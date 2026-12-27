import { embeddedHostOrigin } from "../shared/embedded-canvas.ts";

interface CanvasRecoveryProps {
  message: string;
  retry?: () => void;
  download?: () => void;
}

export function CanvasRecovery({ message, retry, download }: CanvasRecoveryProps) {
  const host = window.parent !== window ? embeddedHostOrigin(location.search) : undefined;

  return (
    <div className="sd-panel canvas-recovery">
      <p>{message}</p>
      <div className="row">
        {retry && (
          <button type="button" onClick={retry}>
            Retry canvas
          </button>
        )}
        {download && (
          <button type="button" onClick={download}>
            Download local copy
          </button>
        )}
        {host ? (
          <>
            <button
              type="button"
              onClick={() => window.parent.postMessage({ type: "system-design.library" }, host)}
            >
              All diagrams
            </button>
            <button
              type="button"
              onClick={() => window.parent.postMessage({ type: "system-design.reopen" }, host)}
            >
              Reopen diagram
            </button>
          </>
        ) : (
          <a href="/">All diagrams</a>
        )}
      </div>
    </div>
  );
}
