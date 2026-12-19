type BandDuderLogoProps = {
  variant?: "dark" | "light";
  compact?: boolean;
  className?: string;
};

export function BandDuderLogo({
  variant = "dark",
  compact = false,
  className
}: BandDuderLogoProps) {
  if (compact) {
    return (
      <img
        src="/brand/bandduder-mark.svg"
        alt="BandDuder"
        width={40}
        height={40}
        className={className ?? "h-10 w-10 shrink-0"}
      />
    );
  }

  const src = variant === "light"
    ? "/brand/bandduder-wordmark-light.svg"
    : "/brand/bandduder-wordmark-dark.svg";

  return (
    <img
      src={src}
      alt="BandDuder"
      width={220}
      height={48}
      className={className ?? "h-10 w-auto max-w-full"}
    />
  );
}
