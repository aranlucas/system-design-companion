import {
  assertBoundary,
  isCreatedDiagram,
  isApiFailure,
  isBrowserSession,
  isTemplateList,
  isDiagramPage,
  type BrowserSession,
  type Template,
  type DiagramPage,
  type Diagram,
} from "./validation.ts";
import { useRef, useState } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { getJson } from "./queries.ts";
import { apiErrorMessage } from "./api-error.ts";
import { CopyRow } from "./copy-row.tsx";
import { linkFor, remember, setupCommands } from "./local.ts";

function initialCursor(): string | null {
  return null;
}

export function Home() {
  const queryClient = useQueryClient();

  const session = useQuery({
    queryKey: ["session"],
    queryFn: ({ signal }) => getJson<BrowserSession>("/api/auth/session", signal, isBrowserSession),
  });

  const signedIn = session.data?.signedIn;

  const logout = useMutation({
    mutationFn: async () => {
      const response = await fetch("/api/auth/logout", { method: "POST" });

      if (!response.ok) {
        throw new Error("Could not sign out. Try again.");
      }
    },
    onSuccess: async () => {
      await queryClient.cancelQueries();
      queryClient.removeQueries({ queryKey: ["diagrams"] });
      queryClient.removeQueries({ queryKey: ["templates"] });
      queryClient.setQueryData<BrowserSession>(["session"], (data) => ({
        ...data,
        signedIn: false,
      }));
    },
  });

  return (
    <main className="home" id="workspace">
      <header className="home-header">
        <div className="brand">
          <img src="/icons/system-design-128.png" width="44" height="44" alt="" />
          <div>
            <h1>System Design</h1>
            <p className="muted">
              A shared Excalidraw canvas for you, your interviewer, and your agent.
            </p>
          </div>
        </div>
        {signedIn && (
          <button
            type="button"
            className="quiet"
            disabled={logout.isPending}
            onClick={() => logout.mutate()}
          >
            {logout.isPending ? "Signing out…" : "Sign out"}
          </button>
        )}
      </header>
      {session.error && (
        <div role="alert" className="notice error">
          <p>Could not check your sign-in. {session.error.message}</p>
          <button
            type="button"
            onClick={() => {
              session.refetch().catch(() => {});
            }}
          >
            Retry sign-in check
          </button>
        </div>
      )}
      {logout.error && (
        <p role="alert" className="notice error">
          {logout.error.message}
        </p>
      )}
      <div className="home-workspace">
        <div className="workspace-main">
          {session.isLoading && (
            <section className="start-panel" aria-busy="true">
              <h2>Opening your workspace</h2>
              <output className="muted">Checking sign-in…</output>
              <div className="skeleton" />
              <div className="skeleton short" />
            </section>
          )}
          {signedIn === false && (
            <section className="start-panel">
              <h2>Start with a shared canvas.</h2>
              <p>
                Sketch the architecture, work through the tradeoffs, and bring your interviewer or
                agent onto the same canvas.
              </p>
              {session.data?.authEnabled && (
                <a className="primary action" href="/api/auth/login">
                  Sign in <span aria-hidden="true">→</span>
                </a>
              )}
              {session.data?.authEnabled === false && (
                <p>
                  Sign-in is not configured on this workspace. Ask the workspace owner to enable it.
                </p>
              )}
              <p className="muted">
                Sign in to create diagrams and open your private library. Only the owner can open a
                diagram.
              </p>
            </section>
          )}
          {signedIn && (
            <>
              <NewDiagram />
              <DiagramLibrary />
            </>
          )}
        </div>
        <aside className="setup-panel" aria-labelledby="agent-title">
          <h2 id="agent-title">Bring your agent</h2>
          <p className="muted">One canvas. A shared conversation.</p>
          <ol className="setup-steps">
            <li>
              <strong>Connect once</strong>
              <p className="muted">Add System Design to Claude Code or Codex.</p>
            </li>
            <li>
              <strong>Share your canvas</strong>
              <p className="muted">Give your authorized agent the private diagram URL.</p>
            </li>
            <li>
              <strong>Design together</strong>
              <p className="muted">Sketch, inspect the design, and save versions as you go.</p>
            </li>
          </ol>
          <details className="agent-commands">
            <summary>Agent setup commands</summary>
            <p className="muted">Run the command for your client in your terminal.</p>
            {setupCommands().map(({ client, cmd }) => (
              <CopyRow key={client} label={client} text={cmd} />
            ))}
          </details>
          <p className="muted setup-note">
            The canvas menu keeps sharing, versions, and the component library close at hand.
          </p>
        </aside>
      </div>
    </main>
  );
}

function NewDiagram() {
  const [name, setName] = useState("");
  const [template, setTemplate] = useState("");

  const templatesQuery = useQuery({
    queryKey: ["templates", true],
    queryFn: ({ signal }) => getJson<Template[]>("/api/templates", signal, isTemplateList),
  });

  const templates = templatesQuery.data ?? [];

  const creation = useMutation({
    mutationFn: async () => {
      const response = await fetch("/api/diagrams", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name || "Untitled", template }),
      });

      const body: unknown = await response.json();

      if (!response.ok) {
        throw new Error(
          apiErrorMessage(isApiFailure(body) ? body : {}, "Could not create the diagram."),
        );
      }

      assertBoundary(body, isCreatedDiagram);

      return body;
    },
    onSuccess: (diagram) => {
      remember({ id: diagram.id, name: diagram.name });
      location.href = linkFor(diagram.id);
    },
  });

  return (
    <section className="start-panel" aria-labelledby="new-diagram-title">
      <h2 id="new-diagram-title">New diagram</h2>
      <p className="muted">Start from a blank canvas or give your design a framework.</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();

          if (!creation.isPending) {
            creation.mutate();
          }
        }}
        className="create-form"
      >
        <div className="field">
          <label htmlFor="new-diagram-name">Diagram name</label>
          <input
            id="new-diagram-name"
            maxLength={120}
            placeholder="e.g. Design a fleet telemetry system"
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={creation.isPending}
          />
        </div>
        <div className="field">
          <label htmlFor="diagram-template">Starting point</label>
          <select
            id="diagram-template"
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
            disabled={creation.isPending || templatesQuery.isLoading}
          >
            <option value="">Blank canvas</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id} title={t.description}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className="primary" disabled={creation.isPending}>
          {creation.isPending ? "Creating…" : "Create diagram"}
        </button>
      </form>
      {template && (
        <p className="muted">{templates.find((item) => item.id === template)?.description}</p>
      )}
      {templatesQuery.error && (
        <div role="alert" className="notice error">
          <p>Starting points could not be loaded. You can still create a blank canvas.</p>
          <button
            type="button"
            onClick={() => {
              templatesQuery.refetch().catch(() => {});
            }}
          >
            Retry starting points
          </button>
        </div>
      )}
      {creation.error && (
        <p role="alert" className="notice error">
          {creation.error.message} Your name and starting point are preserved; try creating again.
        </p>
      )}
    </section>
  );
}

const pageSize = 50;
const searchPageLimit = 5;

function DiagramLibrary() {
  const queryClient = useQueryClient();
  const searchInput = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [searching, setSearching] = useState(false);

  const diagrams = useInfiniteQuery({
    queryKey: ["diagrams"],
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: String(pageSize) });

      if (pageParam) {
        params.set("cursor", pageParam);
      }

      return getJson<DiagramPage>(`/api/diagrams?${params}`, signal, isDiagramPage);
    },
    initialPageParam: initialCursor(),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    refetchInterval: 10_000,
  });

  const items = diagrams.data?.pages.flatMap((page) => page.items) ?? [];

  const remove = useMutation({
    mutationFn: async (diagram: Diagram) => {
      const response = await fetch(`/api/diagrams/${diagram.id}`, { method: "DELETE" });

      if (!response.ok) {
        throw new Error("Could not delete diagram. Please try again.");
      }

      return diagram.id;
    },
    onSuccess: async (id) => {
      await queryClient.cancelQueries({ queryKey: ["diagrams"] });
      queryClient.setQueryData<InfiniteData<DiagramPage>>(
        ["diagrams"],
        (data) =>
          data && {
            ...data,
            pages: data.pages.map((page) => ({
              ...page,
              items: page.items.filter((diagram) => diagram.id !== id),
            })),
          },
      );
      await queryClient.invalidateQueries({ queryKey: ["diagrams"] });
    },
  });

  const term = search.trim().toLocaleLowerCase();
  const matches = (item: Diagram) => item.name.toLocaleLowerCase().includes(term);
  const visibleItems = items.filter(matches);

  function updateSearch(value: string) {
    if (searching) {
      queryClient.cancelQueries({ queryKey: ["diagrams"] }).catch(() => {});
    }

    setSearch(value);
  }

  async function searchOlder() {
    if (!term || !diagrams.data || !diagrams.hasNextPage || diagrams.isFetching || searching) {
      return;
    }

    setSearching(true);
    const start = diagrams.data.pages.length;

    try {
      for (let i = 0; i < searchPageLimit; i++) {
        // oxlint-disable-next-line no-await-in-loop -- each page supplies the next cursor
        const result = await diagrams.fetchNextPage();
        // Cancellation and errors keep earlier pages without appending a new one.
        const page = result.data?.pages[start + i];

        if (!page?.nextCursor || page.items.some(matches)) {
          break;
        }
      }
    } finally {
      setSearching(false);
    }
  }

  function removeDiagram(diagram: Diagram) {
    if (
      window.confirm(
        `Delete “${diagram.name}”? This permanently removes its canvas, images and saved versions for everyone.`,
      )
    ) {
      remove.mutate(diagram);
    }
  }

  return (
    <section className="diagram-library" aria-labelledby="library-title">
      <div className="section-heading">
        <h2 id="library-title">Your diagrams</h2>
        <output className="muted">
          {searching && "Searching… "}
          {term && `Showing ${visibleItems.length} of `}
          {items.length} loaded
        </output>
      </div>
      {items.length > 0 && (
        <form
          className="field search-field"
          onSubmit={(event) => {
            event.preventDefault();
            searchOlder().catch(() => {});
          }}
        >
          <label htmlFor="diagram-search">Find a diagram</label>
          <input
            ref={searchInput}
            id="diagram-search"
            type="search"
            placeholder="Search by name"
            value={search}
            onChange={(e) => updateSearch(e.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                updateSearch("");
              }
            }}
          />
          {term && (
            <div className="row">
              {diagrams.hasNextPage && (
                <button type="submit" disabled={diagrams.isFetching || searching}>
                  Search older diagrams
                </button>
              )}
              <button
                type="button"
                className="quiet"
                onClick={() => {
                  updateSearch("");
                  searchInput.current?.focus();
                }}
              >
                Clear search
              </button>
            </div>
          )}
          {term && diagrams.hasNextPage && (
            <span className="muted">
              Press Enter to search up to {pageSize * searchPageLimit} older diagrams. Search stops
              on the first page with a match.
            </span>
          )}
        </form>
      )}
      {diagrams.isLoading && (
        <div aria-busy="true">
          <output className="muted">Loading your diagrams…</output>
          <div className="skeleton" />
          <div className="skeleton" />
        </div>
      )}
      {diagrams.error && (
        <div role="alert" className="notice error">
          <p>{diagrams.error.message}</p>
          <button
            type="button"
            disabled={diagrams.isFetching || searching}
            onClick={() => {
              const nextPage = term ? searchOlder : diagrams.fetchNextPage;
              const retry = diagrams.isFetchNextPageError ? nextPage : diagrams.refetch;

              retry().catch(() => {});
            }}
          >
            Retry diagrams
          </button>
        </div>
      )}
      {remove.error && (
        <p role="alert" className="notice error">
          {remove.error.message}
        </p>
      )}
      {!diagrams.isLoading && !diagrams.error && items.length === 0 && (
        <div className="empty-library">
          <h3>Your first design starts above.</h3>
          <p className="muted">
            Create a diagram, or ask your agent to create one. Your private canvases will appear
            here.
          </p>
          <button
            type="button"
            className="quiet"
            onClick={() => document.querySelector<HTMLInputElement>("#new-diagram-name")?.focus()}
          >
            Name your first diagram
          </button>
        </div>
      )}
      {items.length > 0 && !searching && !diagrams.error && visibleItems.length === 0 && (
        <div className="empty-library">
          <h3>
            {diagrams.hasNextPage
              ? "No matches in loaded diagrams."
              : "No diagrams match your search."}
          </h3>
        </div>
      )}
      <ul className="list diagram-list">
        {visibleItems.map((d) => (
          <li key={d.id}>
            <a href={linkFor(d.id)}>
              <span>{d.name}</span>
              <span className="muted">
                Created{" "}
                {new Date(d.createdAt).toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                })}
              </span>
            </a>
            <button
              type="button"
              className="quiet delete-diagram"
              disabled={remove.isPending}
              aria-label={`Delete ${d.name}`}
              onClick={() => removeDiagram(d)}
            >
              {remove.isPending && remove.variables.id === d.id ? "Deleting…" : "Delete"}
            </button>
          </li>
        ))}
      </ul>
      {diagrams.hasNextPage && !term && (
        <button
          type="button"
          disabled={diagrams.isFetching}
          onClick={() => {
            diagrams.fetchNextPage().catch(() => {});
          }}
        >
          {diagrams.isFetchingNextPage ? "Loading…" : "Load more diagrams"}
        </button>
      )}
    </section>
  );
}
