const SIZE_PX = {
  sm: 32,
  md: 44,
  lg: 64
} as const;

type DuderAvatarProps = {
  size?: keyof typeof SIZE_PX;
  className?: string;
};

export function DuderAvatar({ size = "md", className }: DuderAvatarProps) {
  const px = SIZE_PX[size];
  return (
    <img
      src="/brand/duder-avatar.svg"
      alt="Duder"
      width={px}
      height={px}
      className={className ?? "shrink-0 rounded-full"}
      style={{ width: px, height: px }}
    />
  );
}
