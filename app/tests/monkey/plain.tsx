import { useState } from "react";
import { RaisedButton } from "@/components/ui/raised-button";
export default function Plain() {
  const [n, setN] = useState(0);
  return <div style={{ padding: 24, height: 640 }}><h2 id="title">v0</h2><RaisedButton onClick={() => setN(n + 1)}>Count {n}</RaisedButton></div>;
}
