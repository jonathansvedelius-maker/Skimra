import { Component, input, output, signal } from "@angular/core";
import { SkimraClient, SkimraError } from "./courses.api";

@Component({
  selector: "app-login",
  template: `
    <section class="card login-card" aria-labelledby="login-heading">
      <h2 id="login-heading">Logga in</h2>
      <p class="lead">Logga in för att anmäla dig till kurser eller se dina grupper.</p>

      @if (error()) {
        <div id="login-error" class="banner banner-error" role="alert">
          {{ error() }}
        </div>
      }

      <form (submit)="submit($event)" novalidate>
        <div class="field">
          <label for="login-name">Namn</label>
          <input
            id="login-name"
            name="name"
            type="text"
            autocomplete="username"
            required
            [value]="name()"
            [attr.aria-invalid]="error() ? 'true' : null"
            [attr.aria-describedby]="error() ? 'login-error' : null"
            (input)="onName($event)"
          />
        </div>

        <div class="field">
          <label for="login-password">Lösenord</label>
          <input
            id="login-password"
            name="password"
            type="password"
            autocomplete="current-password"
            required
            [value]="password()"
            [attr.aria-invalid]="error() ? 'true' : null"
            [attr.aria-describedby]="error() ? 'login-error' : null"
            (input)="onPassword($event)"
          />
        </div>

        <button class="btn-primary" type="submit" [disabled]="busy()">
          {{ busy() ? "Loggar in…" : "Logga in" }}
        </button>
      </form>
    </section>
  `,
})
export class LoginComponent {
  readonly client = input.required<SkimraClient>();
  readonly signedIn = output<void>();

  protected readonly name = signal("");
  protected readonly password = signal("");
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected onName(event: Event): void {
    this.name.set((event.target as HTMLInputElement).value);
  }

  protected onPassword(event: Event): void {
    this.password.set((event.target as HTMLInputElement).value);
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.name().trim();
    const password = this.password();
    if (!name || !password) {
      this.error.set("Fyll i både namn och lösenord.");
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.client().login(name, password);
      this.password.set("");
      this.signedIn.emit();
    } catch (err) {
      this.error.set(
        err instanceof SkimraError ? err.message : "Det gick inte att logga in just nu.",
      );
    } finally {
      this.busy.set(false);
    }
  }
}
