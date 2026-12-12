import "./GearGlyph.css";

const cup = (
  <>
    <path fill="#582b2a" d="M5 2h14v2h4v6h-2v2h-3v2h-2v2h-2v2h3v2h2v3H5v-3h2v-2h3v-2H8v-2H6v-2H3v-2H1V4h4z" />
    <path fill="#ee983d" d="M2 5h20v5h-2v1H4v-1H2zM6 3h12v10h-2v1h-2v1h-1v4h3v1h2v2H6v-2h2v-1h3v-4h-1v-1H8v-1H6z" />
    <path fill="#582b2a" d="M3 6h2v3H3zM19 6h2v3h-2z" />
    <path fill="#ffda59" d="M6 4h9v8h-2v1H8v-1H7v-2H6zM8 19h8v1H8zM6 20h12v1H6z" />
    <path fill="#a95427" d="M6 5h12v1H6zM10 15h4v1h-4zM11 17h2v1h-2z" />
    <path fill="#fff3ac" d="M6 3h12v1H6zM7 6h2v4H7zM9 10h1v2H9zM8 19h3v1H8z" />
    <path fill="#fff7d1" d="M12 7h1v1h1v1h1v1h-1v1h-1v1h-1v-1h-1v-1h-1V9h1V8h1z" />
  </>
);

const blade = (
  <>
    <path fill="#161c38" d="M17 1h6v6L12 18l2 2-3 3-4-4-4 4H1v-3l4-4-4-4 3-3 2 2z" />
    <path fill="#6990b7" d="M17 2h5v5L11 18l-5-5z" />
    <path fill="#a7eaff" d="M17 2h5v1L9 16l-3-3z" />
    <path fill="#f3ffff" d="M17 2h5v1h-4L7 14l-1-1zM11 11l4-4v1l-4 4zM16 6l3-3h1l-4 4z" />
    <path fill="#4a638e" d="M19 7l-9 9 1 1 9-9z" />
    <path fill="#ab4b39" d="M2 20l5-5 2 2-5 5H2zM2 12l2-2 2 2h3v3h3v3l2 2-2 2z" />
    <path fill="#ffc956" d="M2 11h3v2h3v2h3v3h2v3h-2v-2H9v-2H7v-2H5v-2H2zM1 20h3v3H1z" />
    <path fill="#fff3ae" d="M2 11h2v1H2zM8 14h2v1H8zM11 18h1v1h-1zM1 20h2v1H1z" />
    <path fill="#4a2746" d="M6 14h4v4H6z" />
    <path fill="#ff7047" d="M7 15h2v2H7z" />
    <path fill="#ffe5c7" d="M7 15h1v1H7z" />
  </>
);

const ward = (
  <>
    <path fill="#151c32" d="M9 1h6v1h4v1h3v10h-1v3h-2v2h-2v2h-2v2h-2v1h-2v-1H9v-2H7v-2H5v-2H3v-3H2V3h3V2h4z" />
    <path fill="#da8341" d="M9 2h6v1h4v1h2v9h-1v2h-2v2h-2v2h-2v2h-4v-2H8v-2H6v-2H4v-2H3V4h2V3h4z" />
    <path fill="#ffd974" d="M9 2h6v1h4v1h2v2H3V4h2V3h4zM3 6h2v7h1v2h1v2H6v-2H4v-2H3zM8 17h2v2H8z" />
    <path fill="#18383a" d="M10 4h4v1h4v1h1v6h-1v2h-1v2h-2v2h-2v1h-2v-1H9v-2H7v-2H6v-2H5V6h1V5h4z" />
    <path fill="#2b7561" d="M6 7h2v7H7v-2H6zM9 6h2v11H9zM12 5h2v12h-2zM15 6h3v6h-1v2h-2z" />
    <path fill="#81b765" d="M6 7h1v3H6zM9 6h1v7H9zM12 5h1v11h-1zM15 6h1v5h-1z" />
    <path fill="#ffd67d" d="M11 6h2v2h2v1h2v2h-2v1h-2v3h-2v-3H9v-1H7V9h2V8h2z" />
    <path fill="#fff5c3" d="M9 2h5v1H9zM5 3h3v1H5zM3 4h2v3H3zM11 8h2v1h-2z" />
    <path fill="#1e7376" d="M11 9h2v2h-2z" />
  </>
);

const boots = (
  <>
    <path fill="#201c35" d="M7 2h14v3h-1v6h2v2h1v5H9v-1H6v-4H3v-3H1V5h6z" />
    <path fill="#518cb4" d="M9 3h11v2h-1v7h2v2h1v3H9z" />
    <path fill="#a2eee3" d="M10 3h10v2H10zM15 6h4v2h-4zM17 12h3v1h-3zM20 14h2v1h-2z" />
    <path fill="#c68044" d="M15 9h4v2h-4zM15 16h7v1h-7z" />
    <path fill="#201c35" d="M1 5h14v3h-1v6h2v1h2v2h1v5H4v-7H3v-3H2V9H1z" />
    <path fill="#387a95" d="M2 6h12v2h-1v7h2v1h2v2h1v3H5v-8H4V9H2z" />
    <path fill="#64c8c0" d="M5 8h6v2h-1v4h1v2h2v1h4v1H8v-3H7v-2H5z" />
    <path fill="#ffb355" d="M2 6h12v2H2zM7 13h6v2H7zM5 20h13v1H5z" />
    <path fill="#b1fff1" d="M1 8h4v1h2v1h2v3H6v-1H4v-1H2v-1H1zM5 13h4v2H6zM12 16h3v1h-3z" />
    <path fill="#fff2b0" d="M2 6h6v1H2zM9 13h2v2H9zM5 20h3v1H5z" />
    <path fill="#efffff" d="M1 8h3v1H1zM4 10h2v1H4zM10 3h4v1h-4z" />
  </>
);

const charm = (
  <>
    <path fill="#4a2750" d="M9 1h6v5h3v2h2v3h3v4h-3v3h-2v2h-4v3h-4v-3H6v-2H4v-3H1v-4h3V8h2V6h3z" />
    <path fill="#ffd567" d="M10 2h4v1h1v3h-2v2h-2V6H9V3h1zM5 9h2V7h10v2h2v3h3v2h-3v3h-2v2h-4v3h-2v-3H7v-2H5v-3H2v-2h3z" />
    <path fill="#ae5148" d="M7 9h10v2h1v4h-2v3H8v-3H6v-4h1zM5 15h2v2H5zM13 18h4v1h-4zM11 4h2v2h-2z" />
    <path fill="#471f64" d="M10 7h4v2h2v2h1v4h-2v2h-2v1h-2v-1H9v-2H7v-4h1V9h2z" />
    <path fill="#9e53cc" d="M11 8h2v1h1v1h1v2h1v2h-2v2h-4v-2H8v-2h1v-2h2z" />
    <path fill="#ef97ef" d="M11 8h2v2h-1v3h-2v1H8v-2h1v-2h2zM13 14h2v1h-2z" />
    <path fill="#fff7d6" d="M11 10h1v2h-2v-1h1zM7 7h3v1H7zM5 9h1v3H5zM10 2h3v1h-3zM19 1h1v2h2v1h-2v2h-1V4h-2V3h2z" />
  </>
);

const parcel = (
  <>
    <path fill="#53344a" d="M3 5h18v15H3z" />
    <path fill="#a56d4e" d="M4 6h16v13H4z" />
    <path fill="#ebb573" d="M4 6h16v5H4zM10 11h4v8h-4z" />
    <path fill="#fff2a1" d="M10 6h4v7h-4z" />
  </>
);
const items = [cup, blade, ward, boots, charm];

export function GearGlyph({ kind, className }: { kind: number; className?: string }) {
  return (
    <span className={className ? `gear-glyph ${className}` : "gear-glyph"} data-kind={kind} aria-hidden="true">
      <svg viewBox="0 0 24 24" shapeRendering="crispEdges">{items[kind] ?? parcel}</svg>
    </span>
  );
}
