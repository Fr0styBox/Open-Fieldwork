'use client';

import { useRef, useState } from 'react';
import { Eraser, Upload } from 'lucide-react';
import { Button, ErrorMessage } from '../ui';

export function SignaturePad({ disabled, onUpload }: { disabled?: boolean; onUpload: (file: File) => Promise<void> }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [hasInk, setHasInk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function upload(file: File) {
    setBusy(true);
    setError('');
    try {
      await onUpload(file);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to upload signature.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="checklist-signature-pad">
      <p>Draw with a pointer or touch, or upload an image of the signature.</p>
      <canvas
        ref={canvasRef}
        width={800}
        height={240}
        aria-label="Signature drawing area. A file upload alternative is available below."
        onPointerDown={(event) => {
          if (disabled || busy || event.button !== 0) return;
          const canvas = event.currentTarget,
            context = canvas.getContext('2d');
          if (!context) return;
          const bounds = canvas.getBoundingClientRect();
          context.lineWidth = 2.5;
          context.lineCap = 'round';
          context.lineJoin = 'round';
          context.strokeStyle = '#284d39';
          context.beginPath();
          context.moveTo(
            ((event.clientX - bounds.left) * canvas.width) / bounds.width,
            ((event.clientY - bounds.top) * canvas.height) / bounds.height,
          );
          canvas.setPointerCapture(event.pointerId);
          drawing.current = true;
        }}
        onPointerMove={(event) => {
          if (!drawing.current || disabled || busy) return;
          const canvas = event.currentTarget,
            context = canvas.getContext('2d');
          if (!context) return;
          const bounds = canvas.getBoundingClientRect();
          context.lineTo(
            ((event.clientX - bounds.left) * canvas.width) / bounds.width,
            ((event.clientY - bounds.top) * canvas.height) / bounds.height,
          );
          context.stroke();
          setHasInk(true);
        }}
        onPointerUp={() => {
          drawing.current = false;
        }}
        onPointerCancel={() => {
          drawing.current = false;
        }}
      />
      <div className="checklist-signature-actions">
        <Button
          type="button"
          variant="ghost"
          disabled={disabled || busy || !hasInk}
          onClick={() => {
            const canvas = canvasRef.current;
            canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
            setHasInk(false);
            setError('');
          }}
        >
          <Eraser size={14} />
          Clear drawing
        </Button>
        <label className={`button secondary upload-button ${disabled || busy ? 'disabled' : ''}`}>
          <Upload size={14} />
          Upload signature
          <input
            aria-label="Upload signature image"
            type="file"
            accept="image/png,image/jpeg"
            disabled={disabled || busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void upload(file);
              event.target.value = '';
            }}
          />
        </label>
        <Button
          type="button"
          busy={busy}
          disabled={disabled || !hasInk}
          onClick={() => {
            const canvas = canvasRef.current;
            if (!canvas) return;
            canvas.toBlob((blob) => {
              if (blob) void upload(new File([blob], 'signature.png', { type: 'image/png' }));
              else setError('Unable to read the drawing. Try uploading a signature image.');
            }, 'image/png');
          }}
        >
          Use drawing
        </Button>
      </div>
      {error && <ErrorMessage message={error} />}
    </div>
  );
}
