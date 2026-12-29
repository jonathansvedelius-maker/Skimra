import { Component, input, output, signal } from "@angular/core";
import { MyGroups, SkimraButton, SkimraClient, SkimraError } from "./courses.api";

@Component({
  selector: "app-leader",
  template: `
    <section class="stack" aria-labelledby="leader-heading">
      <div class="item-head">
        <h2 id="leader-heading">Kurser du leder</h2>
      </div>

      @if (error()) {
        <div class="banner banner-error" role="alert">{{ error() }}</div>
      }

      @if (group(); as groupData) {
        @if (groupData.courses.items.length === 0) {
          <div class="card">
            <p class="empty">Du leder ingen kurs.</p>
          </div>
        } @else {
          <div class="group-grid">
            @for (course of groupData.courses.items; track course.id) {
              <article class="card">
                <div class="item-head">
                  <div>
                    <h3>{{ course.name }}</h3>
                    <p class="meta">Startar {{ course.starts }}</p>
                  </div>
                  <span class="badge" [class]="statusBadge(course.status)">
                    {{ course.status }}
                  </span>
                </div>

                @if (course.entries.items.length === 0) {
                  <p class="empty course-entries">Ingen är anmäld än.</p>
                } @else {
                  <div class="course-entries">
                    @for (entry of course.entries.items; track entry.id) {
                      <div class="entry-row">
                        <div class="entry-info">
                          <span class="entry-name">{{ entry.owner }}</span>
                          @if (entry.wish) {
                            <span class="meta">Önskemål: {{ entry.wish }}</span>
                          }
                          <span>
                            <span class="badge" [class]="entryBadge(entry.status)">
                              {{ entry.status }}
                            </span>
                          </span>
                        </div>

                        <div class="actions">
                          @if (entry.absent; as absentButton) {
                            <button
                              type="button"
                              class="btn-quiet"
                              [disabled]="busyKey() === entry.id + ':absent'"
                              (click)="mark(entry.id + ':absent', absentButton, 'Markerad som utebliven.')"
                            >
                              Utebliven
                            </button>
                          }
                          @if (entry.done; as doneButton) {
                            <button
                              type="button"
                              class="btn-primary"
                              [disabled]="busyKey() === entry.id + ':done'"
                              (click)="mark(entry.id + ':done', doneButton, 'Markerad som genomförd.')"
                            >
                              Genomförd
                            </button>
                          }
                        </div>
                      </div>
                    }
                  </div>
                }
              </article>
            }
          </div>
        }
      }
    </section>
  `,
})
export class LeaderComponent {
  readonly client = input.required<SkimraClient>();
  readonly group = input<MyGroups | undefined>();
  readonly announced = output<string>();

  protected readonly busyKey = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);

  protected statusBadge(status: "Öppen" | "Pågår" | "Avslutad" | "Inställd"): string {
    switch (status) {
      case "Öppen":
        return "badge badge-ok";
      case "Pågår":
        return "badge badge-accent";
      case "Avslutad":
        return "badge badge-muted";
      case "Inställd":
        return "badge badge-danger";
    }
  }

  protected entryBadge(status: "Anmäld" | "Genomförd" | "Utebliven"): string {
    switch (status) {
      case "Anmäld":
        return "badge badge-ok";
      case "Genomförd":
        return "badge badge-accent";
      case "Utebliven":
        return "badge badge-warn";
    }
  }

  protected async mark(
    key: string,
    button: SkimraButton<void, false>,
    message: string,
  ): Promise<void> {
    this.busyKey.set(key);
    this.error.set(null);
    try {
      await this.client().press(button);
      this.announced.emit(message);
    } catch (err) {
      this.error.set(
        err instanceof SkimraError ? err.message : "Det gick inte att uppdatera deltagaren.",
      );
    } finally {
      this.busyKey.set(null);
    }
  }
}
