import { IconTool } from '@tabler/icons-react';

export function Placeholder(props: { title: string }) {
  return (
    <section data-testid="view-placeholder">
      <div className="head">
        <div>
          <h1>{props.title}</h1>
        </div>
      </div>
      <div className="panel soon">
        <IconTool size={28} stroke={1.5} aria-hidden="true" />
        <div className="newsrv-title">Kommt noch</div>
        <div className="k">Dieser Bereich ist im Gerüst der App noch leer.</div>
      </div>
    </section>
  );
}
