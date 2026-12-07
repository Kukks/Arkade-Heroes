import "./GearGlyph.css";

export function GearGlyph({ kind, className }: { kind: number; className?: string }) {
  return <span className={className ? `gear-glyph ${className}` : "gear-glyph"} data-kind={kind} aria-hidden="true"><i /></span>;
}
