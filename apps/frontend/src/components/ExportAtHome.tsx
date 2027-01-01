import { SOURCE_URL } from "../lib/ownerAccess";

const link = "underline underline-offset-2", code = "mt-1 block rounded-lg bg-black/40 px-3 py-2 font-mono text-xs";

/** What a visitor sees after pressing Export on a public studio. */
export default function ExportAtHome() {
  return <div className="mt-3 space-y-4">
    <p>This website is for editing and previewing. To export a video, run the free app on your own computer.</p>
    <a href={`${SOURCE_URL}/archive/refs/heads/main.zip`} className="inline-block rounded-full bg-white px-5 py-2.5 font-semibold text-black">Download the app</a>
    <ol className="list-decimal space-y-3 pl-5">
      <li>Install <a className={link} href="https://nodejs.org" target="_blank" rel="noopener noreferrer">Node.js</a> 24 or newer, then unzip the download.</li>
      <li>Open a terminal in its <code>apps/frontend</code> folder and run these, one at a time:
        <code className={code}>npm ci</code><code className={code}>npm run dev</code></li>
      <li>Open <code>http://localhost:3000</code> and add your song, cover and lyrics again.</li>
      <li>Set up export once with the <a className={link} href={`${SOURCE_URL}/blob/main/apps/renderer/README.md`} target="_blank" rel="noopener noreferrer">export guide</a>. Videos are made on a free Google Colab or Kaggle GPU, using your own accounts.</li>
      <li>Press <b>Export video</b>. With Colab, the MP4 is saved in your Downloads folder.</li>
    </ol>
    <p className="text-white/70">Your project stays in this tab only. To keep timed lyrics, use <b>Download synced lyrics</b> in the Lyrics panel before you leave.</p>
    <p><a className={`${link} text-white/70`} href="/api/login" target="_blank" rel="noopener">Owner sign-in</a></p>
  </div>;
}
