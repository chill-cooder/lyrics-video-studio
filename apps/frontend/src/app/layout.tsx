import "../styles/globals.css";

export const metadata = {
  title: "Lyrics Video",
  description: "Personal solo-maintained web app",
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