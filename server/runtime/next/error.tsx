/** next/error: the error page. */
export default function NextError({ statusCode, title }: { statusCode: number; title?: string }) {
  return <h1>{statusCode} {title}</h1>;
}
