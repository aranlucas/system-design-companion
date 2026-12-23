interface CanvasRecoveryProps {
  message: string;
  retry?: () => void;
  download?: () => void;
}

export function CanvasRecovery({ message, retry, download }: CanvasRecoveryProps) {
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
        <a href="/">All diagrams</a>
      </div>
    </div>
  );
}
