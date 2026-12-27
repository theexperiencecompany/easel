import { useEffect, useState } from "react";
export default function Ticks() {
  const [n, setN] = useState(0);
  useEffect(() => { const t = setInterval(() => setN((x) => x + 1), 16); return () => clearInterval(t); }, []);
  return <div style={{ padding: 24, height: 400 }}><h2 id="title">v0</h2><p>{n}</p></div>;
}
