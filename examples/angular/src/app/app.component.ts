import { Component, OnDestroy, OnInit, computed, signal } from "@angular/core";
import {
  ApiName,
  Apis,
  SkimraClient,
  SkimraError,
  SkimraListenStatus,
  SkimraRole,
  SkimraSubscription,
  SkimraUser,
} from "./courses.api";
import { LeaderComponent } from "./leader.component";
import { LoginComponent } from "./login.component";
import { ParticipantComponent } from "./participant.component";

/** What each role may read. A request is refused as a whole when one part is for somebody else. */
const FOR_ROLE = {
  Participant: ["Offers", "MyCourses"],
  Leader: ["MyGroups"],
  Office: [],
} as const satisfies Record<SkimraRole, readonly ApiName[]>;

@Component({
  selector: "app-root",
  imports: [LoginComponent, ParticipantComponent, LeaderComponent],
  template: `
    <a class="skip-link" href="#main-content">Hoppa till innehållet</a>

    <header class="topbar">
      <div class="topbar-inner">
        <div class="brand">
          <h1 class="brand-title">Kurser</h1>
          @if (status() === "reconnecting") {
            <span class="conn-dot" role="status">Återansluter…</span>
          }
        </div>

        @if (user(); as current) {
          <div class="user-bar">
            <span class="user-pill">
              <strong>{{ current.name }}</strong>
              <span class="user-role">{{ current.label }}</span>
            </span>
            <button
              type="button"
              class="btn-quiet"
              [disabled]="loggingOut()"
              (click)="logout()"
            >
              Logga ut
            </button>
          </div>
        }
      </div>
    </header>

    <main id="main-content" class="shell" tabindex="-1">
      <div class="sr-only" aria-live="polite" aria-atomic="true">{{ notice() }}</div>

      @if (notice()) {
        <div class="banner banner-ok" role="status">{{ notice() }}</div>
      }

      @if (contractMismatch()) {
        <div class="banner banner-warn" role="alert">
          <strong>Sidan behöver laddas om</strong>
          Servern har en annan version av kursernas gränssnitt än den här sidan byggdes för. Ladda om webbläsaren eller bygg om sidan.
        </div>
      }

      @if (loadError()) {
        <div class="banner banner-error" role="alert">
          {{ loadError() }}
        </div>
      }

      @if (contractMismatch()) {
        <!-- Nothing is drawn from a server of another version. -->
      } @else if (loading()) {
        <div class="loading-box" aria-busy="true" role="status">
          Laddar kurser…
        </div>
      } @else if (!user()) {
        <app-login [client]="client" (signedIn)="onSignedIn()" />
      } @else if (isParticipant()) {
        <app-participant
          [client]="client"
          [open]="data().Offers"
          [mine]="data().MyCourses"
          (announced)="announce($event)"
        />
      } @else if (isLeader()) {
        <app-leader
          [client]="client"
          [group]="data().MyGroups"
          (announced)="announce($event)"
        />
      } @else {
        <section class="card">
          <h2>Ingen vy för den här rollen</h2>
          <p class="lead">
            Den här exempelsidan är byggd för deltagare och kursledare.
          </p>
        </section>
      }
    </main>
  `,
})
export class AppComponent implements OnInit, OnDestroy {
  protected readonly client = new SkimraClient({
    onContractMismatch: () => this.contractMismatch.set(true),
  });

  protected readonly loading = signal(true);
  protected readonly loggingOut = signal(false);
  protected readonly user = signal<SkimraUser | null>(null);
  protected readonly data = signal<Partial<Apis>>({});
  protected readonly status = signal<SkimraListenStatus>("connecting");
  protected readonly loadError = signal<string | null>(null);
  protected readonly contractMismatch = signal(false);
  protected readonly notice = signal("");

  protected readonly isParticipant = computed(() => this.user()?.role === "Participant");
  protected readonly isLeader = computed(() => this.user()?.role === "Leader");

  private subscription: SkimraSubscription | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;

  ngOnInit(): void {
    void this.connect();
  }

  ngOnDestroy(): void {
    this.stopListening();
    if (this.noticeTimer !== null) {
      clearTimeout(this.noticeTimer);
    }
  }

  protected async onSignedIn(): Promise<void> {
    this.notice.set("");
    this.loadError.set(null);
    await this.connect();
  }

  protected async logout(): Promise<void> {
    this.loggingOut.set(true);
    this.loadError.set(null);
    try {
      await this.client.logout();
      this.stopListening();
      this.user.set(null);
      this.data.set({});
      this.announce("Du är utloggad.");
    } catch (err) {
      this.loadError.set(
        err instanceof SkimraError ? err.message : "Det gick inte att logga ut.",
      );
    } finally {
      this.loggingOut.set(false);
    }
  }

  protected announce(text: string): void {
    this.notice.set(text);
    if (this.noticeTimer !== null) {
      clearTimeout(this.noticeTimer);
    }
    this.noticeTimer = setTimeout(() => {
      this.notice.set("");
      this.noticeTimer = null;
    }, 4500);
  }

  private async connect(): Promise<void> {
    this.stopListening();
    this.loading.set(true);
    this.loadError.set(null);
    try {
      const me = await this.client.me();
      this.user.set(me.user);
      const apis: readonly ApiName[] = me.user ? FOR_ROLE[me.user.role] : [];
      if (!apis.length) {
        this.data.set({});
        this.loading.set(false);
        return;
      }
      const snapshot = await this.client.read(apis);
      this.user.set(snapshot.user);
      this.data.set(snapshot.data);
      this.contractMismatch.set(snapshot.contractMismatch);
      this.loading.set(false);
      this.startListening(apis);
    } catch (err) {
      this.loading.set(false);
      this.loadError.set(
        err instanceof SkimraError ? err.message : "Kunde inte nå servern.",
      );
    }
  }

  private startListening(apis: readonly ApiName[]): void {
    this.stopListening();
    this.subscription = this.client.listen(apis, {
      onStatus: (next) => this.status.set(next),
      onData: (snapshot) => {
        this.user.set(snapshot.user);
        this.data.set(snapshot.data);
        this.contractMismatch.set(snapshot.contractMismatch);
        this.loadError.set(null);
      },
      onError: (err) => {
        if (err.status === 401 || err.status === 403) {
          // Signed out, or given another role. Ask again who this is.
          void this.connect();
        } else {
          this.loadError.set(err.message);
        }
      },
    });
  }

  private stopListening(): void {
    this.subscription?.close();
    this.subscription = null;
  }
}
