import { FIGURE_PATHS } from "@/lib/clinical/figure-paths";
import { FIGURE_FRAME, injuryLine, markPosition, type BodyView } from "@/lib/clinical/injury-locations";

const FIGURES: { view: BodyView; caption: string }[] = [
  { view: "F", caption: "R — Front — L" },
  { view: "B", caption: "L — Back — R" },
];

/** Front and back figures with the medic's numbered injury marks, and their meaning. */
export function BodyChart({ marks }: { marks: readonly string[] }) {
  return (
    <div className="flex flex-wrap items-start gap-x-8 gap-y-4 px-5 py-4">
      <div className="flex gap-6">
        {FIGURES.map(({ view, caption }) => (
          <figure key={view} className="w-32 text-center sm:w-36">
            <svg viewBox={`0 0 ${FIGURE_FRAME.width} ${FIGURE_FRAME.height}`} className="w-full" aria-hidden>
              <path d={FIGURE_PATHS[view].body} fill="#ffffff" />
              <path d={FIGURE_PATHS[view].lines} fill="#1c2630" fillRule="evenodd" />
              {marks.map((mark, i) => {
                const at = markPosition(mark);
                if (!at || at.view !== view) return null;
                return (
                  <g key={mark} transform={`translate(${at.x} ${at.y})`}>
                    <path d="M-14-14 14 14M-14 14 14-14" stroke="#c62828" strokeWidth={8} strokeLinecap="round" />
                    <circle cx={30} cy={-28} r={22} fill="#c62828" />
                    <text x={30} y={-18} fontSize={28} fontWeight={700} fill="#ffffff" textAnchor="middle">
                      {i + 1}
                    </text>
                  </g>
                );
              })}
            </svg>
            <figcaption className="mt-1 text-xs text-muted">{caption}</figcaption>
          </figure>
        ))}
      </div>
      <div className="min-w-0 flex-[1_1_240px]">
        <h3 className="text-xs text-muted">Location of injury (R / L: the casualty&rsquo;s own right / left)</h3>
        {marks.length === 0 ? (
          <p className="mt-1 text-sm text-muted">Not recorded</p>
        ) : (
          <ol className="mt-1 flex list-decimal flex-col gap-1 pl-5 text-sm">
            {marks.map(mark => (
              <li key={mark}>{injuryLine(mark)}</li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
