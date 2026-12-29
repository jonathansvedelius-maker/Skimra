import { Component, computed, input, output, signal } from "@angular/core";
import { MyCourses, Offers, SkimraButton, SkimraClient, SkimraError } from "./courses.api";

@Component({
  selector: "app-participant",
  template: `
    <div class="grid-two">
      <div class="stack">
        @if (open()?.add; as addForm) {
          <section class="card" aria-labelledby="signup-heading">
            <h2 id="signup-heading">Anmäl dig till en kurs</h2>
            <p class="lead">
              Är kursen full ställs du i kö. Du får platsen av dig själv när någon avbokar.
            </p>

            @if (formError()) {
              <div id="signup-error" class="banner banner-error" role="alert">
                {{ formError() }}
              </div>
            }

            <form (submit)="submit($event)" novalidate>
              <div class="field">
                <label for="entry-course">Kurs</label>
                <select
                  id="entry-course"
                  name="course"
                  [value]="selectedCourse()"
                  [attr.aria-invalid]="errorField() === 'course' ? 'true' : null"
                  [attr.aria-describedby]="errorField() === 'course' ? 'signup-error' : null"
                  (change)="onCourseChange($event)"
                >
                  <option value="">Välj en kurs…</option>
                  @for (choice of courseChoices(); track choice.value) {
                    <option [value]="choice.value">{{ choice.label }}</option>
                  }
                </select>
              </div>

              <div class="field">
                <label for="entry-wish">
                  Önskemål <span class="optional-note">(valfritt)</span>
                </label>
                <input
                  id="entry-wish"
                  name="wish"
                  type="text"
                  [value]="wish()"
                  [attr.aria-invalid]="errorField() === 'wish' ? 'true' : null"
                  [attr.aria-describedby]="errorField() === 'wish' ? 'signup-error' : null"
                  (input)="onWishInput($event)"
                />
              </div>

              <button
                class="btn-primary"
                type="submit"
                [disabled]="submitting() || courseChoices().length === 0"
              >
                {{ submitting() ? "Skickar…" : "Anmäl mig" }}
              </button>
            </form>
          </section>
        }

        <section class="card" aria-labelledby="open-courses-heading">
          <h2 id="open-courses-heading">Öppna kurser</h2>
          @if (open(); as openData) {
            @if (openData.courses.items.length === 0) {
              <p class="empty">Inga kurser är öppna för anmälan just nu.</p>
            } @else {
              <ul class="item-list">
                @for (course of openData.courses.items; track course.id) {
                  <li class="item-card">
                    <div class="item-head">
                      <h3>{{ course.name }}</h3>
                      @if (course.taken >= course.seats) {
                        <span class="badge badge-warn">Fullsatt</span>
                      } @else {
                        <span class="badge badge-ok">Platser kvar</span>
                      }
                    </div>
                    <p class="meta">Startar {{ course.starts }}</p>
                    <p class="meta">
                      {{ course.taken }} av {{ course.seats }} platser är tagna
                      @if (course.waiting !== undefined && course.waiting > 0) {
                        · {{ course.waiting }} i kö
                      }
                    </p>
                  </li>
                }
              </ul>
            }
          }
        </section>
      </div>

      <section class="card" aria-labelledby="my-courses-heading">
        <h2 id="my-courses-heading">Mina kurser</h2>

        @if (actionError()) {
          <div class="banner banner-error" role="alert">{{ actionError() }}</div>
        }

        @if (mine(); as mineData) {
          @if (mineData.entries.items.length === 0) {
            <p class="empty">Du har inte anmält dig till någon kurs.</p>
          } @else {
            <ul class="item-list">
              @for (entry of mineData.entries.items; track entry.id) {
                <li class="item-card" (keydown.escape)="cancelConfirm.set(null)">
                  <div class="item-head">
                    <h3>{{ entry.course }}</h3>
                    @if (entry.courseStatus === "Inställd") {
                      <span class="badge badge-danger">Inställd</span>
                    } @else if (entry.status === "Genomförd") {
                      <span class="badge badge-accent">Genomförd</span>
                    } @else if (entry.status === "Utebliven") {
                      <span class="badge badge-muted">Utebliven</span>
                    } @else if (entry.placed) {
                      <span class="badge badge-ok">Du har plats</span>
                    } @else if (entry.waiting > 0) {
                      <span class="badge badge-warn">Köplats {{ entry.waiting }}</span>
                    }
                  </div>
                  <p class="meta">Startar {{ entry.starts }}</p>
                  @if (entry.wish) {
                    <p class="wish">Önskemål: {{ entry.wish }}</p>
                  }
                  @if (entry.courseStatus === "Inställd") {
                    <p class="field-error">Kursen är inställd.</p>
                  }
                  @if (entry.cancel; as cancelButton) {
                    <div class="actions">
                      @if (cancelConfirm() === entry.id) {
                        <button
                          type="button"
                          class="btn-danger-solid"
                          [disabled]="cancellingId() === entry.id"
                          (click)="confirmCancel(entry.id, cancelButton)"
                        >
                          {{ cancellingId() === entry.id ? "Avbokar…" : "Bekräfta avbokning" }}
                        </button>
                        <button
                          type="button"
                          class="btn-quiet"
                          [disabled]="cancellingId() === entry.id"
                          (click)="cancelConfirm.set(null)"
                        >
                          Behåll
                        </button>
                      } @else {
                        <button
                          type="button"
                          class="btn-danger"
                          (click)="cancelConfirm.set(entry.id)"
                        >
                          Avboka
                        </button>
                      }
                    </div>
                  }
                </li>
              }
            </ul>
          }
        }
      </section>
    </div>
  `,
})
export class ParticipantComponent {
  readonly client = input.required<SkimraClient>();
  readonly open = input<Offers | undefined>();
  readonly mine = input<MyCourses | undefined>();
  readonly announced = output<string>();

  protected readonly selectedCourse = signal("");
  protected readonly wish = signal("");
  protected readonly submitting = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly errorField = signal<string | null>(null);
  protected readonly cancelConfirm = signal<number | null>(null);
  protected readonly cancellingId = signal<number | null>(null);
  protected readonly actionError = signal<string | null>(null);

  protected readonly courseChoices = computed(() => {
    const fields = this.open()?.add.fields ?? [];
    const courseField = fields.find((f) => f.name === "course");
    return courseField?.choices ?? [];
  });

  protected onCourseChange(event: Event): void {
    this.selectedCourse.set((event.target as HTMLSelectElement).value);
  }

  protected onWishInput(event: Event): void {
    this.wish.set((event.target as HTMLInputElement).value);
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    const form = this.open()?.add;
    if (!form) return;
    const course = this.selectedCourse();
    if (!course) {
      this.formError.set("Välj en kurs först.");
      this.errorField.set("course");
      return;
    }
    this.submitting.set(true);
    this.formError.set(null);
    this.errorField.set(null);
    try {
      const wish = this.wish().trim();
      await this.client().send(form, {
        course,
        wish: wish ? wish : null,
      });
      this.selectedCourse.set("");
      this.wish.set("");
      this.announced.emit("Anmälan är sparad.");
    } catch (err) {
      if (err instanceof SkimraError) {
        this.formError.set(err.message);
        this.errorField.set(err.field ?? null);
      } else {
        this.formError.set("Anmälan kunde inte sparas.");
      }
    } finally {
      this.submitting.set(false);
    }
  }

  protected async confirmCancel(
    id: number,
    button: SkimraButton<void, true>,
  ): Promise<void> {
    this.cancellingId.set(id);
    this.actionError.set(null);
    try {
      await this.client().press(button);
      this.cancelConfirm.set(null);
      this.announced.emit("Anmälan är avbokad.");
    } catch (err) {
      this.actionError.set(
        err instanceof SkimraError ? err.message : "Det gick inte att avboka.",
      );
    } finally {
      this.cancellingId.set(null);
    }
  }
}
