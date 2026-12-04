import { Notice } from "@volvel/ui";
import { Archive } from "lucide-react";

/**
 * What a deploy takes out of use and keeps, said before it is deployed (POLISH-010): a retired
 * table's rows, a retired column's values. The release screen's preview and the table screen's
 * draft notice both say it with this.
 */
export function RetiredData({
  cautions,
}: {
  cautions: { path: string; message: string }[] | undefined;
}) {
  if (!cautions || cautions.length === 0) return null;
  return (
    <Notice tone="attention">
      <span className="flex items-center gap-1.5 font-medium">
        <Archive aria-hidden="true" size={14} /> Data this hides, and keeps
      </span>
      <ul className="mt-1 mb-0 pl-5">
        {cautions.map((one) => (
          <li key={one.message} className="[overflow-wrap:anywhere]">
            {one.message}
          </li>
        ))}
      </ul>
    </Notice>
  );
}
