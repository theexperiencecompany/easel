import { useState } from "react";
export default function Heavy() {
  const [n, setN] = useState(0);
  return <div style={{ padding: 24, height: 700, overflow: "hidden" }}><h2 id="title">v0</h2><button type="button" onClick={() => setN(n + 1)}>Again {n}</button>{Array.from({ length: 4000 }, (_, i) => <span key={i} style={{ display: "inline-block", width: 12, height: 12, margin: 1, borderRadius: 3, background: `hsl(${(i + n * 40) % 360} 60% 50%)` }} />)}</div>;
}
