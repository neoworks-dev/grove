<!--
  A GitHub pane: the issues or pull requests of a repository as a list, or one of them as a page.
  Everything goes through the person's own `gh` login, and a write waits for a confirmation in the
  pane before it is sent. The pane's place is in the layout's pane state, so a restored layout comes
  back to the same list or item.
-->
<script lang="ts">
  import { View } from "@neoworks/svelte-gpui/ui";
  import type { FileIconSource } from "../explorer/fileIcons";
  import { colors } from "../theme/tokens";
  import ItemList from "./ItemList.svelte";
  import ItemPage from "./ItemPage.svelte";
  import { parseReference, type ItemKind, type ItemSummary, type ListFilter, type PullFile, type ReviewEvent } from "./model";
  import type { GithubService } from "./service";
  import Toolbar from "./Toolbar.svelte";
  import Unavailable from "./Unavailable.svelte";

  interface Props {
    github: GithubService;
    /** Where the changed files take their icons from. */
    icons: FileIconSource;
    /** The pane this is drawn in. */
    leafId?: string;
  }

  let { github, icons, leafId = "main" }: Props = $props();

  const view = $derived(github.view(leafId));
  const focusRequested = $derived(github.focusRequested(leafId));

  // A pane restored with the layout, or just split off another, reads what it shows.
  $effect(() => {
    void github.ensureLoaded(leafId);
  });

  /** What was typed in the box: an item to go to, or text to search the list for. */
  function submit(text: string): void {
    const reference = parseReference(text);
    if (reference === null) {
      void github.setSearch(leafId, text.trim());
      return;
    }
    let repo = reference.repo;
    if (repo === null) {
      repo = view.place.repo;
    }
    void github.showReference(leafId, { repo, number: reference.number, kind: reference.kind });
  }
</script>

<View style={{ flex: 1, minHeight: 0, background: colors.surface }}>
  <Toolbar
    {view}
    {focusRequested}
    onfocused={() => github.focusServed(leafId)}
    onkind={(kind: ItemKind) => void github.setListKind(leafId, kind)}
    onfilter={(filter: ListFilter) => void github.setFilter(leafId, filter)}
    onsubmit={submit}
    onback={() => void github.back(leafId)}
    onreload={() => void github.reload(leafId)}
    onbrowser={() => github.openInBrowser(leafId)}
  />
  {#if view.failure !== null}
    <Unavailable failure={view.failure} onretry={() => void github.reload(leafId)} />
  {:else if view.place.view === "item"}
    <ItemPage
      item={view.item}
      checkout={view.checkout}
      {icons}
      onbrowser={() => github.openInBrowser(leafId)}
      oncheckout={() => void github.checkOutPullRequest(leafId)}
      onreview={() => void github.reviewPullRequest(leafId)}
      onfile={(file: PullFile) => void github.openFile(leafId, file)}
      viewed={view.viewed}
      ontoggleViewed={(path: string) => github.toggleViewed(leafId, path)}
      since={view.since}
      onsince={() => void github.reviewSinceLastReview(leafId)}
      ondraft={(text: string) => github.setDraft(leafId, text)}
      oncomment={() => github.askToComment(leafId)}
      onstate={(state: "open" | "closed") => github.askToSetState(leafId, state)}
      onconfirm={() => void github.confirmWrite(leafId)}
      oncancel={() => github.cancelWrite(leafId)}
      review={view.review}
      onreviewbody={(text: string) => github.setReviewBody(leafId, text)}
      onsubmitreview={(event: ReviewEvent) => void github.askToReview(leafId, event)}
    />
  {:else}
    <ItemList list={view.list} kind={view.place.listKind} onopen={(item: ItemSummary) => void github.showItem(leafId, item)} />
  {/if}
</View>
