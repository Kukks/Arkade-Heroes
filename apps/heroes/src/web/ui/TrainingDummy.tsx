import "./TrainingDummy.css";

function StrawHand() {
  return <g>
    <path fill="#20152f" d="M1 22h3v1h3v1h5v9H6v1H2v-3H0v-4h2v-2H1z" />
    <path fill="#c57332" d="M2 23h2v1h3v1h4v7H6v1H3v-2h3v-1H1v-2h5v-1H3v-2H2z" />
    <path fill="#ffca50" d="M2 23h2v1h3v1h3v2H6v-1H4v-1H2zM1 28h8v1H1zM4 31h3v-1h2v1H7v1H4z" />
    <path fill="#fff19f" d="M2 23h2v1H2zM1 28h4v1H1zM4 31h2v1H4z" />
    <path fill="#20152f" d="M9 23h4v1h2v9h-2v1H9z" />
    <path fill="#21606c" d="M10 24h2v1h2v7h-2v1h-2z" />
    <path fill="#60e9bb" d="M10 24h2v4h-2zM13 25h1v2h-1zM10 30h2v1h-2z" />
  </g>;
}

export function TrainingDummy({ effect }: { effect?: string | undefined }) {
  return <svg className="training-dummy" data-hit={!!effect} viewBox="0 0 52 52" aria-hidden="true" shapeRendering="crispEdges">
    <path fill="#20152f" d="M19 44h14v2h3v2h2v3H14v-3h2v-2h3z" />
    <path fill="#884036" d="M20 45h12v2h3v2h2v1H15v-1h2v-2h3z" />
    <path fill="#e08a49" d="M20 45h3v2h-3v2h-3v-2h3zM31 46h1v1h3v2h-2v-1h-2z" />
    <g className="dummy-post">
      <path fill="#20152f" d="M22 18h8v7h13v7H30v17h-8V32H9v-7h13z" />
      <path fill="#73333a" d="M23 20h6v6h12v5H29v17h-6V31H11v-5h12z" />
      <path fill="#cd6b38" d="M23 39h4v9h-4zM13 26h26v3H13z" />
      <path fill="#ffbb5c" d="M23 43h1v4h-1zM13 26h6v1h-6zM34 26h5v1h-5z" />
      <StrawHand />
      <g transform="translate(52 0) scale(-1 1)"><StrawHand /></g>
      <g className="dummy-head">
        <path fill="#20152f" d="M19 9V6h-3V4h5v1h2V2h4v2h1V3h2V2h3V1h5v5h-2v2h-5v2z" />
        <path fill="#ffbf43" d="M20 8V6h-2V5h3v1h2v1h2V5h-1V3h2v2h1v4h-6V8z" />
        <path fill="#269974" d="M28 8V5h1V4h2V3h3V2h3v3h-2v2h-5v1z" />
        <path fill="#bafa6b" d="M29 6V4h2V3h3V2h3v1h-2v1h-3v1h-2v1z" />
        <path fill="#20152f" d="M18 7h15v1h3v2h2v3h1v8h-2v2h-3v2H17v-2h-2v-2h-2V11h2V9h3z" />
        <path fill="#914632" d="M19 8h13v1h3v2h2v3h1v6h-2v2h-3v2H18v-2h-2v-2h-2v-8h2v-2h3z" />
        <path fill="#e59842" d="M19 8h12v1h3v2h2v8h-2v2h-4v1H19v-1h-3v-2h-2v-7h2v-2h3z" />
        <path fill="#ffcd69" d="M19 9h11v1h2v1h2v7h-2v2H18v-1h-2v-2h-1v-5h2v-1h2z" />
        <path fill="#fff09c" d="M19 9h8v1h-7v1h-3v-1h2zM15 12h1v3h-1z" />
        <path fill="#a05234" d="M26 8h1v4h-1zM25 10h4v1h-4zM32 11h2v1h-2zM34 13h2v1h-2zM33 15h3v1h-3z" />
        <path fill="#20152f" d="M17 13h4v1h1v3h-1v1h-4v-1h-1v-3h1zM28 13h4v1h1v3h-1v1h-4v-1h-1v-3h1zM22 18h1v1h3v-1h1v2h-5z" />
        <path fill="#caffed" d="M17 14h2v2h-2zM28 14h2v2h-2z" />
        <path fill="#46b59c" d="M20 16h1v1h-1zM31 16h1v1h-1z" />
        <path fill="#ef7541" d="M16 18h4v1h-4zM29 18h4v1h-4z" />
      </g>
      <path fill="#20152f" d="M16 21h5v1h11v-1h5v1h3v-2h5v-1h4v3h-2v3h-7v1h-5v1H17v-2h-1z" />
      <path fill="#136071" d="M17 22h4v1h11v-1h4v1h5v-2h5v-1h2v1h-2v3h-7v1h-5v1H18v-2h-1z" />
      <path fill="#57e4ae" d="M17 22h4v1h7v1h-8v-1h-3zM33 22h3v1h-3zM39 23h2v-2h5v1h-4v2h-3z" />
      <path fill="#20152f" d="M21 22h10v1h3v2h2v3h1v10h-1v2h-2v2h-3v1H21v-1h-3v-2h-2v-3h-1v-9h1v-2h2v-2h3z" />
      <path fill="#a32240" d="M21 23h10v1h2v2h2v3h1v8h-1v2h-2v2h-3v1h-9v-1h-2v-2h-2v-3h-1v-7h1v-2h2v-2h2z" />
      <path fill="#fa4f42" d="M21 23h9v1h2v2h2v3h1v6h-1v2h-2v2h-3v1h-8v-1h-2v-2h-2v-8h1v-2h1v-2h2z" />
      <path fill="#ffac59" d="M21 23h8v1h-8zM19 25h2v1h-2zM17 28h1v4h-1z" />
      <path fill="#ffd797" d="M22 26h7v1h2v1h1v2h1v5h-1v2h-2v1h-1v1h-7v-1h-2v-2h-1v-7h1v-2h2z" />
      <path fill="#fff8d5" d="M22 26h7v1h2v2h1v5h-1v2h-2v1h-7v-1h-2v-2h-1v-5h1v-2h2z" />
      <path fill="#b91b3a" d="M23 29h5v1h1v5h-1v1h-5v-1h-1v-5h1z" />
      <path fill="#ff5345" d="M23 29h5v5h-5z" />
      <path fill="#ffc288" d="M23 30h2v1h-2z" />
    </g>
    {effect && <g className="dummy-chaff" fill="#ffe38b">
      <path d="M14 25h3v1h-3zM21 22h1v2h-1zM15 33h2v1h-2z" />
      <path d="M34 22h1v3h-1zM38 27h3v1h-3zM37 33h2v1h-2z" />
    </g>}
  </svg>;
}
