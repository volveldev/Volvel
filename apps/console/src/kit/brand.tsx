import { createContext, type ReactNode, useContext, useEffect, useMemo } from "react";
import { useLoad } from "../api.ts";

export interface Branding {
  productName: string;
  /** Whether the operator named the console, or the name is the default. */
  named: boolean;
  logo: boolean;
  /** Changes when the logo does, whoever put it there: the address of the image carries it. */
  logoVersion?: string | null;
  theme: { tokens: Record<string, string>; dark: Record<string, string> };
  /** Where the documentation is on the web, when the operator said. */
  docsUrl?: string | null;
}

const DEFAULT: Branding = {
  productName: "Volvel",
  named: false,
  logo: false,
  theme: { tokens: {}, dark: {} },
};

interface BrandState extends Branding {
  reload: () => void;
}

const BrandContext = createContext<BrandState>({ ...DEFAULT, reload: () => {} });

/** The instance's name and logo for the console, fetched once for every screen. */
export function BrandProvider({ children }: { children: ReactNode }) {
  const loaded = useLoad<Branding>("/instance/branding");
  const value = useMemo<BrandState>(
    () => ({
      ...DEFAULT,
      ...loaded.data,
      reload: () => void loaded.reload(),
    }),
    [loaded.data, loaded.reload],
  );
  useEffect(() => {
    document.title = value.productName;
  }, [value.productName]);
  return <BrandContext.Provider value={value}>{children}</BrandContext.Provider>;
}

export const useBrand = () => useContext(BrandContext);

/** Two letters for the mark when there is no logo: the initials of two words, or the first two letters. */
export function monogram(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters =
    words.length > 1 ? `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}` : name.trim().slice(0, 2);
  return letters.toLowerCase() || "?";
}

/**
 * The instance's mark: its logo when one is set, otherwise its initials on the
 * accent color, cut at one corner like a port.
 */
export function BrandMark({
  size = 32,
  decorative = false,
}: {
  size?: 24 | 30 | 32;
  /** Beside the product's name in text, where reading the name twice is noise. */
  decorative?: boolean;
}) {
  const brand = useBrand();
  const box = size === 24 ? "size-6" : size === 30 ? "size-[30px]" : "size-8";
  if (brand.logo) {
    return (
      <img
        src={`/api/v1/instance/branding/logo?v=${brand.logoVersion ?? ""}`}
        alt={decorative ? "" : brand.productName}
        className={`${box} shrink-0 object-contain`}
      />
    );
  }
  return (
    <span
      {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": brand.productName })}
      className={`vx-port flex ${box} shrink-0 items-center justify-center bg-action font-mono text-label font-bold tracking-tight text-action-ink forced-colors:forced-color-adjust-none`}
    >
      {monogram(brand.productName)}
    </span>
  );
}
