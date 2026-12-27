import { useEffect, useRef } from "react";
export default function Grabs() {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { const t = setInterval(() => field.current?.focus(), 300); return () => clearInterval(t); }, []);
  return <div style={{ padding: 24, height: 500 }}><h2 id="title">v0</h2><input ref={field} placeholder="grabs the keyboard again and again" /></div>;
}
