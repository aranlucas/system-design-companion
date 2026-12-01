interface CanvasRecoveryProps {
  message: string;
  retry?: () => void;
}

export function CanvasRecovery({ message, retry }: CanvasRecoveryProps) {
  return (
    <div className="sd-panel canvas-recovery">
      <p>{message}</p>
      <div className="row">
        {retry && (
          <button type="button" onClick={retry}>
            Retry canvas
          </button>
        )}
        <a href="/">All diagrams</a>
      </div>
    </div>
  );
}
