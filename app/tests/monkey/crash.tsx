import { useState } from "react";
export default function Crash() {
  const [bad, setBad] = useState(false);
  if (bad) throw new Error("It broke when it was clicked");
  return <div style={{ padding: 24, height: 400 }}><h2 id="title">v0</h2><button type="button" onClick={() => setBad(true)}>Break</button></div>;
}
