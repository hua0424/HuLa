<template>
  <section class="size-full p-16px">
    <div class="flex flex-col gap-12px">
      <h1 class="text-18px font-600">{{ title }}</h1>
      <div class="text-14px text-[--text-color]">
        {{ description }}
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
const title = 'Title'
const description = 'Description'
</script>
