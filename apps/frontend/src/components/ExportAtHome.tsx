import { SOURCE_URL } from "../lib/ownerAccess";

const link = "underline underline-offset-2", code = "mt-1 block rounded-lg bg-black/40 px-3 py-2 font-mono text-xs";

/** What a visitor sees after pressing Export on a public studio. */
export default function ExportAtHome() {
  return <div className="mt-3 space-y-4">
    <p>This website is for editing and previewing. To export a video, run the free app on your own computer.</p>
    <a href={`${SOURCE_URL}/archive/refs/heads/main.zip`} className="inline-block rounded-full bg-white px-5 py-2.5 font-semibold text-black">Download the app</a>
    <ol className="list-decimal space-y-3 pl-5">
      <li>Install <a className={link} href="https://nodejs.org" target="_blank" rel="noopener noreferrer">Node.js</a> 24 or newer, the latest <a className={link} href="https://www.google.com/chrome/" target="_blank" rel="noopener noreferrer">Chrome</a> and <a className={link} href="https://ffmpeg.org/download.html" target="_blank" rel="noopener noreferrer">FFmpeg</a>. Then unzip the download.</li>
      <li>Open a terminal in its <code>apps/frontend</code> folder and run these, one at a time:
        <code className={code}>npm ci</code><code className={code}>npm run dev</code></li>
      <li>Open <code>http://localhost:3000</code> and add your song, cover and lyrics again.</li>
      <li>Press <b>Export video</b> and choose <b>This computer</b>. The MP4 is saved in your Downloads folder.</li>
    </ol>
    <p className="text-white/70">Check the <a className={link} href={`${SOURCE_URL}#system-requirements`} target="_blank" rel="noopener noreferrer">system requirements</a> first. On a slower computer, you can use a <a className={link} href={`${SOURCE_URL}/blob/main/apps/renderer/README.md`} target="_blank" rel="noopener noreferrer">free cloud GPU</a> instead.</p>
    <p className="text-white/70">Your project stays in this tab only. To keep timed lyrics, use <b>Download synced lyrics</b> in the Lyrics panel before you leave.</p>
  </div>;
}
