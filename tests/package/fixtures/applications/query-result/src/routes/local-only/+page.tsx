import { api } from "../../../local-api";

export default async function Page() {
  const message = await api.message("local-only");
  const notice = await api.notice("transferable");

  return (
    <main>
      <output id="local-query">{message()?.label}</output>
      <output id="public-query">{notice()}</output>
    </main>
  );
}
