import "../styles/globals.css";

export const metadata = {
  title: "Lyrics Video",
  description: "Turn a song, its cover art and its lyrics into an animated lyric video.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}