<script lang="ts">
  import { fmtNumber, humanDuration, t } from '../../lib/i18n/index.svelte';
  import { parseTrack, project, thin, trackStats, type TrackPoint, type TrackStats } from '../../lib/io/track';

  /** Draws a GPX/TCX trace as plain SVG (no map, no network) with its figures and elevation profile. */
  let { bytes }: { bytes: Uint8Array } = $props();

  const W = 320;
  const H = 220;
  const PW = 320;
  const PH = 80;
  const MAX = 600;

  interface View {
    name: string | null;
    stats: TrackStats;
    line: string;
    start: [number, number];
    end: [number, number];
    profile: string | null;
    count: number;
  }

  /** Computed once, then the parsed points are dropped: only the drawing stays. */
  function build(raw: Uint8Array): View | string {
    try {
      const track = parseTrack(raw);
      const stats = trackStats(track.points);
      const idx = thin(
        track.points.map((_, i) => i),
        MAX,
      );
      const pts: TrackPoint[] = idx.map((i) => track.points[i]);
      const xy = project(pts, W, H);
      const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
      let profile: string | null = null;
      if (stats.minEle != null && stats.maxEle != null && stats.distance > 0) {
        const lo = stats.minEle;
        const span = Math.max(stats.maxEle - lo, 10);
        const parts: string[] = [];
        for (const i of idx) {
          const e = track.points[i].ele;
          if (e == null) continue;
          const x = (stats.cumul[i] / stats.distance) * PW;
          const y = PH - 4 - ((e - lo) / span) * (PH - 12);
          parts.push(`${parts.length ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`);
        }
        if (parts.length > 1) profile = parts.join('');
      }
      return {
        name: track.name,
        stats,
        line,
        start: xy[0],
        end: xy[xy.length - 1],
        profile,
        count: track.points.length,
      };
    } catch (e) {
      return e instanceof Error && e.message === 'track:empty' ? 'empty' : 'unsupported';
    }
  }

  const view = $derived(build(bytes));
  const km = (m: number) => `${fmtNumber(m / 1000, m < 10000 ? 2 : 1)} ${t('track.km')}`;
  const metres = (m: number) => `${fmtNumber(m, 0)} ${t('track.m')}`;
</script>

<div class="track">
  {#if typeof view === 'string'}
    <p class="muted">{view === 'empty' ? t('track.empty') : t('track.unsupported')}</p>
  {:else}
    {#if view.name}<strong>{view.name}</strong>{/if}
    <svg viewBox="0 0 {W} {H}" role="img" aria-label={t('track.label')} class="map">
      <path
        d={view.line}
        fill="none"
        stroke="var(--accent, #3b82f6)"
        stroke-width="3"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <circle cx={view.start[0]} cy={view.start[1]} r="5" fill="#16a34a" stroke="#fff" stroke-width="2" />
      <circle cx={view.end[0]} cy={view.end[1]} r="5" fill="#dc2626" stroke="#fff" stroke-width="2" />
    </svg>
    <dl class="figures">
      <div>
        <dt>{t('track.distance')}</dt>
        <dd>{km(view.stats.distance)}</dd>
      </div>
      {#if view.stats.duration != null}<div>
          <dt>{t('track.duration')}</dt>
          <dd>{humanDuration(0, view.stats.duration)}</dd>
        </div>{/if}
      {#if view.stats.minEle != null}
        <div>
          <dt>{t('track.ascent')}</dt>
          <dd>+{metres(view.stats.ascent)}</dd>
        </div>
        <div>
          <dt>{t('track.descent')}</dt>
          <dd>−{metres(view.stats.descent)}</dd>
        </div>
      {/if}
    </dl>
    {#if view.profile}
      <svg viewBox="0 0 {PW} {PH}" role="img" aria-label={t('track.profile')} class="profile">
        <path d="{view.profile}L{PW} {PH}L0 {PH}Z" fill="var(--accent, #3b82f6)" fill-opacity="0.18" />
        <path d={view.profile} fill="none" stroke="var(--accent, #3b82f6)" stroke-width="2" stroke-linejoin="round" />
      </svg>
      <p class="small muted">{metres(view.stats.minEle ?? 0)} – {metres(view.stats.maxEle ?? 0)}</p>
    {/if}
  {/if}
</div>

<style>
  .track {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px 0;
  }
  .map,
  .profile {
    width: 100%;
    height: auto;
    background: var(--surface-2);
    border-radius: var(--radius-sm);
  }
  .figures {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
    gap: 8px;
    margin: 0;
  }
  .figures dt {
    font-size: 0.8rem;
    color: var(--muted, #888);
  }
  .figures dd {
    margin: 0;
    font-weight: 600;
  }
</style>
