export function JsonViewer({ value }: { value: unknown }) {
  return (
    <pre className="ltr overflow-x-auto rounded-xl bg-muted p-3 font-mono text-xs leading-6">
      {JSON.stringify(value ?? {}, null, 2)}
    </pre>
  );
}
