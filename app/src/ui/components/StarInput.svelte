<script lang="ts">
  /** Five stars to tap: a whole rating from 1 to 5, 0 through the first star's reset, empty when unrated. */
  import { t } from '../../lib/i18n/index.svelte';
  import { RATING_MAX } from '../../lib/domain/rating';

  let {
    value = $bindable<number | null>(null),
    label,
  }: {
    value?: number | null;
    label: string;
  } = $props();

  const stars = Array.from({ length: RATING_MAX }, (_, i) => i + 1);

  /** Tapping the star that is already the rating clears it; 0 is its own button. */
  function pick(n: number) {
    value = value === n ? null : n;
  }
</script>

<div class="stars" role="radiogroup" aria-label={label}>
  <button
    type="button"
    class="zero"
    role="radio"
    aria-checked={value === 0}
    aria-label={t('rating.zero')}
    title={t('rating.zero')}
    onclick={() => (value = value === 0 ? null : 0)}
  >
    0
  </button>
  {#each stars as n (n)}
    <button
      type="button"
      class="star"
      class:on={value !== null && n <= value}
      role="radio"
      aria-checked={value === n}
      aria-label={t('rating.stars', { n })}
      onclick={() => pick(n)}
    >
      {value !== null && n <= value ? '★' : '☆'}
    </button>
  {/each}
  <span class="small muted">{value === null ? t('rating.none') : `${value}/${RATING_MAX}`}</span>
</div>

<style>
  .stars {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  button {
    min-width: 44px;
    min-height: 44px;
    border: 0;
    background: none;
    font: inherit;
    font-size: 1.7rem;
    line-height: 1;
    color: var(--muted);
    cursor: pointer;
  }
  .star.on {
    color: #f5a524;
  }
  .zero {
    font-size: 0.95rem;
    font-weight: 600;
    min-width: 32px;
  }
  .zero[aria-checked='true'] {
    color: var(--text, inherit);
    text-decoration: underline;
  }
  .stars span {
    margin-left: 8px;
  }
</style>
