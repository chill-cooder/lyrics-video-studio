import { OWNER_ONLY, SOURCE_URL } from "../lib/ownerAccess";

export default function OwnerOnlyNotice() {
  return <div role="status" className="my-3 rounded-2xl bg-black/30 p-3 text-sm text-amber-100">
    <p>{OWNER_ONLY}</p>
    <p className="mt-2">
      <a className="underline" href={SOURCE_URL} target="_blank" rel="noopener noreferrer">Get your own copy</a>
    </p>
  </div>;
}
