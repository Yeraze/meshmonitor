<template>
  <!--
    Static, server-rendered list of every gallery script grouped by author.
    The interactive gallery only shows scripts inside a modal, so this list is
    what search engines, AI crawlers and no-JS readers see. Data comes from
    docs/.vitepress/data/user-scripts.json, the same file the gallery uses.
  -->
  <div class="scripts-by-author">
    <p class="authors-summary">
      {{ scriptsData.length }} scripts from {{ groups.length }} authors.
    </p>

    <nav class="author-index" aria-label="Authors">
      <a v-for="group in groups" :key="group.author" :href="`#${authorAnchor(group.author)}`" class="author-chip">
        {{ group.author }} <span class="author-chip-count">{{ group.scripts.length }}</span>
      </a>
    </nav>

    <section
      v-for="group in groups"
      :key="group.author"
      :id="authorAnchor(group.author)"
      class="author-section"
    >
      <h3 class="author-heading">
        <a v-if="group.url" :href="group.url" target="_blank" rel="noopener noreferrer author">{{ group.author }}</a>
        <template v-else>{{ group.author }}</template>
        <span class="author-heading-meta">
          {{ group.scripts.length }} {{ group.scripts.length === 1 ? 'script' : 'scripts' }}
          · <a :href="`?author=${encodeURIComponent(group.author)}`" @click.prevent="openInGallery(group.author)">open in gallery</a>
        </span>
      </h3>

      <ul class="author-scripts">
        <li v-for="script in group.scripts" :key="script.filename" class="author-script">
          <div class="author-script-title">
            <span v-if="script.icon" class="author-script-icon" aria-hidden="true">{{ script.icon }}</span>
            <a :href="scriptSourceUrl(script)" target="_blank" rel="noopener noreferrer"><strong>{{ script.name }}</strong></a>
            <span class="author-script-lang">{{ script.language }}</span>
          </div>
          <p class="author-script-desc">{{ script.description }}</p>
          <p v-if="script.exampleTrigger" class="author-script-trigger">
            Trigger: <code>{{ script.exampleTrigger }}</code>
          </p>
        </li>
      </ul>
    </section>
  </div>
</template>

<script setup lang="ts">
import scriptsData from '../data/user-scripts.json'
import { authorAnchor, groupByAuthor, scriptSourceUrl, type GalleryScript } from '../utils/scriptLinks'

const groups = groupByAuthor(scriptsData as GalleryScript[])

// Handled by UserScriptsGallery, which opens its modal filtered to this author.
// The ?author= href still works when opened in a new tab: the gallery reads it on mount.
const openInGallery = (author: string) => {
  window.dispatchEvent(new CustomEvent('mm-user-scripts:author', { detail: author }))
}
</script>

<style scoped>
.authors-summary {
  color: var(--vp-c-text-2);
}

.author-index {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin: 1rem 0 1.5rem;
}

.author-chip {
  padding: 0.2rem 0.65rem;
  border: 1px solid var(--vp-c-divider);
  border-radius: 999px;
  font-size: 0.85rem;
  text-decoration: none;
}

.author-chip:hover {
  border-color: var(--vp-c-brand-1);
}

.author-chip-count {
  margin-left: 0.25rem;
  opacity: 0.6;
}

.author-section {
  scroll-margin-top: calc(var(--vp-nav-height) + 1rem);
}

.author-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.5rem 0.75rem;
}

.author-heading-meta {
  font-size: 0.85rem;
  font-weight: 400;
  color: var(--vp-c-text-2);
}

.author-scripts {
  list-style: none;
  padding-left: 0;
}

.author-script {
  margin: 0 0 1rem;
  padding: 0.75rem 1rem;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg-soft);
}

.author-script + .author-script {
  margin-top: 0.75rem;
}

.author-script-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.author-script-lang {
  font-size: 0.75rem;
  padding: 0.05rem 0.45rem;
  border-radius: 4px;
  background: var(--vp-c-default-soft);
  color: var(--vp-c-text-2);
}

.author-script-desc,
.author-script-trigger {
  margin: 0.35rem 0 0;
  font-size: 0.9rem;
}

.author-script-trigger {
  color: var(--vp-c-text-2);
}
</style>
