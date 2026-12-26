export default function Page() {
  const label: number = "Typed TSX" as string;
  const props = { label: label };

  return <main>{props.label}</main>;
}
