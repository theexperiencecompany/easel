import { useState } from "react";
export default function Dialog() {
  const [open, setOpen] = useState(false);
  return <div style={{ padding: 24, height: 560 }}><h2 id="title">v0</h2><button type="button" onClick={() => setOpen(true)}>Open</button>{open && <div role="dialog" style={{ marginTop: 20, padding: 20, background: "#333" }}><input autoFocus placeholder="in the dialog" /><button type="button" onClick={() => setOpen(false)}>Close</button></div>}</div>;
}
