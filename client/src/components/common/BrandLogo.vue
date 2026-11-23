<template>
  <span class="brand-logo" role="img" aria-label="nlistly">
    <svg class="brand-logo-mark" viewBox="0 0 100 100" aria-hidden="true" focusable="false">
      <path
        d="M18 80V48C18 25 35 14 50 14C69 14 82 28 82 48V80"
        fill="none"
        stroke="currentColor"
        stroke-width="19"
        stroke-linecap="round" />
      <path
        d="M18 80V49C18 38 22 29 30 23"
        fill="none"
        stroke="#72E2BE"
        stroke-width="19"
        stroke-linecap="round" />
    </svg>
    <span class="brand-logo-name" aria-hidden="true">nlistly</span>
  </span>
</template>

<style scoped>
.brand-logo {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  color: #115e59;
  vertical-align: middle;
  text-decoration: none;
}

.brand-logo-mark {
  display: block;
  width: 52px;
  height: 52px;
  flex-shrink: 0;
}

.brand-logo-name {
  font-family:
    "Inter",
    system-ui,
    -apple-system,
    "Segoe UI",
    Roboto,
    sans-serif;
  font-size: 2.5rem;
  line-height: 1.2;
  font-weight: 600;
  letter-spacing: -0.04em;
}

:global(:root[data-theme$="-dark"] .brand-logo) {
  color: #fff;
}
</style>
