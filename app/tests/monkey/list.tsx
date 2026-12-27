export default function List() {
  return <div style={{ padding: 24, height: 600 }}><h2 id="title">v0</h2><div id="scroller" style={{ height: 420, overflow: "auto" }}>{Array.from({ length: 300 }, (_, i) => <p key={i}>Row {i}</p>)}</div></div>;
}
