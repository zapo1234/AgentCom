import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Poste conseillère – Elyamaje",
  robots: { index: false, follow: false },
};

export default function LayoutConseillere({ children }: { children: React.ReactNode }) {
  return children;
}
