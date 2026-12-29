/-!
# The central rule of Skimra, proved for a small model of the language

If the check accepts an app, then whoever opens a screen learns nothing about the protected fields
that the purpose of the screen does not list. Not from what the screen shows, not from which records
are there, and not from the log, however many buttons are pressed.

The check here is `src/check/flow.rs`, `statements.rs` and `expressions.rs` written again, with the
same names where that is possible. `README.md` in this folder says what is left out.
-/

namespace Skimra

abbrev Data := Nat
abbrev Id := Nat
abbrev Val := Int
/-- The name of the data and of the field. -/
abbrev FieldId := Nat × Nat

/-! ## The language -/

inductive Expr where
  | lit (v : Val)
  /-- A value that was named with `let`. The latest is 0. -/
  | var (n : Nat)
  /-- A field of a record. The innermost record is 0, and the others are reached with `as`. -/
  | field (n : Nat) (f : Nat)
  /-- Any calculation or comparison. `k` says which. -/
  | bin (k : Nat) (a b : Expr)
  | mask (e : Expr)
  /-- `sum(value where cond)` over the records of `d`. `count` is the sum of 1. -/
  | fold (d : Data) (cond value : Expr)
deriving Repr

inductive Stmt where
  | skip
  | seq (a b : Stmt)
  /-- `let` and the rest of the block, where the name can be used. -/
  | letIn (e : Expr) (rest : Stmt)
  | assign (f : Nat) (e : Expr)
  | ite (cond : Expr) (a b : Stmt)
  | change (d : Data) (cond : Expr) (body : Stmt)
  | removeAll (d : Data) (cond : Expr)
  /-- Removes the record that the button belongs to. -/
  | remove
  | add (d : Data) (values : List (Nat × Expr))
  | log (e : Expr)
deriving Repr

/-- A button in a list: `list Data { if guard { button { body } } }`. -/
structure Button where
  data : Data
  guard : Expr
  body : Stmt
deriving Repr

/-- A list on a screen: `list Data where cond { text value }`. -/
structure Shown where
  data : Data
  cond : Expr
  value : Expr
deriving Repr

/-! ## What happens when it runs -/

structure Store where
  ids : Data → List Id
  next : Data → Id
  val : Data → Id → Nat → Val
  log : List Val

/-- The records around the code, the innermost first. -/
abbrev Records := List (Data × Id)

section Run
-- What each calculation does. The proof holds for all of them.
variable (op : Nat → Val → Val → Val)

def eval (σ : Store) : List Val → Records → Expr → Val
  | _, _, .lit v => v
  | ρ, _, .var n => ρ.getD n 0
  | _, rs, .field n f => match rs[n]? with
    | some (d, i) => σ.val d i f
    | none => 0
  | ρ, rs, .bin k a b => op k (eval σ ρ rs a) (eval σ ρ rs b)
  | _, _, .mask _ => 0
  | ρ, rs, .fold d c v =>
    (((σ.ids d).filter fun i => eval σ ρ ((d, i) :: rs) c != 0).map
      fun i => eval σ ρ ((d, i) :: rs) v).sum

def Store.set (σ : Store) (d : Data) (i : Id) (f : Nat) (v : Val) : Store :=
  { σ with val := fun d' i' f' => if d' = d ∧ i' = i ∧ f' = f then v else σ.val d' i' f' }

def Store.keep (σ : Store) (d : Data) (stays : Id → Bool) : Store :=
  { σ with ids := fun d' => if d' = d then (σ.ids d).filter stays else σ.ids d' }

/-- A new record. Fields without a value get 0. -/
def Store.insert (σ : Store) (d : Data) (values : List (Nat × Val)) : Store :=
  { σ with
    ids := fun d' => if d' = d then σ.ids d ++ [σ.next d] else σ.ids d'
    next := fun d' => if d' = d then σ.next d + 1 else σ.next d'
    val := fun d' i f =>
      if d' = d ∧ i = σ.next d then (values.lookup f).getD 0 else σ.val d' i f }

def exec : Stmt → List Val → Records → Store → Store
  | .skip, _, _, σ => σ
  | .seq a b, ρ, rs, σ => exec b ρ rs (exec a ρ rs σ)
  | .letIn e s, ρ, rs, σ => exec s (eval op σ ρ rs e :: ρ) rs σ
  | .assign f e, ρ, rs, σ => match rs with
    | (d, i) :: _ => σ.set d i f (eval op σ ρ rs e)
    | [] => σ
  | .ite c a b, ρ, rs, σ => if eval op σ ρ rs c != 0 then exec a ρ rs σ else exec b ρ rs σ
  | .change d c s, ρ, rs, σ =>
    -- Which records it concerns is decided before the first one is changed.
    ((σ.ids d).filter fun i => eval op σ ρ ((d, i) :: rs) c != 0).foldl
      (fun σ i => exec s ρ ((d, i) :: rs) σ) σ
  | .removeAll d c, ρ, rs, σ => σ.keep d fun i => !(eval op σ ρ ((d, i) :: rs) c != 0)
  | .remove, _, rs, σ => match rs with
    | (d, i) :: _ => σ.keep d fun j => j != i
    | [] => σ
  | .add d vs, ρ, rs, σ => σ.insert d (vs.map fun (f, e) => (f, eval op σ ρ rs e))
  | .log e, ρ, rs, σ => { σ with log := eval op σ ρ rs e :: σ.log }

/-- Somebody presses a button on a record. Without the record or the button nothing happens. -/
def press (σ : Store) (b : Button) (i : Id) : Store :=
  if i ∈ σ.ids b.data ∧ eval op σ [] [(b.data, i)] b.guard != 0 then
    exec op b.body [] [(b.data, i)] σ
  else σ

def pressAll (σ : Store) (presses : List (Button × Id)) : Store :=
  presses.foldl (fun σ p => press op σ p.1 p.2) σ

/-- What a list on a screen shows: which records, and a value for each. -/
def show_ (σ : Store) (s : Shown) : List (Id × Val) :=
  ((σ.ids s.data).filter fun i => eval op σ [] [(s.data, i)] s.cond != 0).map
    fun i => (i, eval op σ [] [(s.data, i)] s.value)

end Run

/-! ## The check -/

def sub (a b : List FieldId) : Bool := a.all b.contains

structure App where
  /-- The protected fields. -/
  secret : List FieldId
  /-- What each purpose lists after `uses`. -/
  purposes : List (List FieldId)
  /-- `thinned`: protected fields that have decided which records of this data there are. -/
  thinned : Data → List FieldId

/-- A named value: whether it is protected, and the protected fields behind it. -/
abbrev Names := List (Bool × List FieldId)

section Check
variable (app : App)

/-- Whether a value is protected (`personal`). -/
def bit : Names → List Data → Expr → Bool
  | _, _, .lit _ => false
  | Γ, _, .var n => (Γ.getD n (false, [])).1
  | _, Δ, .field n f => match Δ[n]? with
    | some d => app.secret.contains (d, f)
    | none => false
  | Γ, Δ, .bin _ a b => bit Γ Δ a || bit Γ Δ b
  | _, _, .mask _ => false
  | Γ, Δ, .fold d c v => !(app.thinned d).isEmpty || bit Γ (d :: Δ) c || bit Γ (d :: Δ) v

/-- The protected fields behind a value (`button_reads`). -/
def reads : Names → List Data → Expr → List FieldId
  | _, _, .lit _ => []
  | Γ, _, .var n => (Γ.getD n (false, [])).2
  | _, Δ, .field n f => match Δ[n]? with
    | some d => if app.secret.contains (d, f) then [(d, f)] else []
    | none => []
  | Γ, Δ, .bin _ a b => reads Γ Δ a ++ reads Γ Δ b
  | Γ, Δ, .mask e => reads Γ Δ e
  | Γ, Δ, .fold d c v => app.thinned d ++ reads Γ (d :: Δ) c ++ reads Γ (d :: Δ) v

/-- What surrounds a statement. -/
structure Around where
  /-- A protected value has decided that the code runs. -/
  raised : Bool
  /-- The same, but only inside the button. -/
  decided : Bool
  /-- A protected value has decided which records the list has. -/
  gone : Bool
  /-- How many changes to many records there are around it. -/
  many : Nat

def Around.led (a : Around) : Bool := a.raised || (a.gone && a.many != 0)

def Around.under (a : Around) (protected_ : Bool) : Around :=
  { a with raised := a.raised || protected_, decided := a.decided || protected_ }

variable (all from_ : List FieldId)

/-- P002, P003 and P007: a value on its way into a field. `all` is everything the button reads. -/
def store (a : Around) (d : Data) (f : Nat) (b : Bool) : Bool :=
  if app.secret.contains (d, f) then
    !(b || a.led) || app.purposes.all fun p => !p.contains (d, f) || sub all p
  else !b && !a.led

/-- `from_` is what decided that the button is there (`chosen_by`). -/
def check : Names → List Data → Around → Stmt → Bool
  | _, _, _, .skip => true
  | Γ, Δ, a, .seq s t => check Γ Δ a s && check Γ Δ a t
  | Γ, Δ, a, .letIn e s =>
    sub (reads app Γ Δ e) all && check ((bit app Γ Δ e, reads app Γ Δ e) :: Γ) Δ a s
  | Γ, Δ, a, .assign f e => match Δ with
    | d :: _ => sub (reads app Γ Δ e) all && store app all a d f (bit app Γ Δ e)
    | [] => false
  | Γ, Δ, a, .ite c s t =>
    sub (reads app Γ Δ c) all
      && check Γ Δ (a.under (bit app Γ Δ c)) s && check Γ Δ (a.under (bit app Γ Δ c)) t
  | Γ, Δ, a, .change d c s =>
    sub (app.thinned d) all && sub (reads app Γ (d :: Δ) c) all
      && check Γ (d :: Δ)
        { a.under (!(app.thinned d).isEmpty || bit app Γ (d :: Δ) c) with many := a.many + 1 } s
  | Γ, Δ, a, .removeAll d c =>
    !a.decided && sub from_ (app.thinned d)
      && (!bit app Γ (d :: Δ) c || sub (reads app Γ (d :: Δ) c) (app.thinned d))
  | _, Δ, a, .remove => match Δ with
    | d :: _ => a.many == 0 && !a.decided && sub from_ (app.thinned d)
    | [] => false
  | Γ, Δ, a, .add d vs =>
    !a.decided && sub from_ (app.thinned d) && vs.all fun (f, e) =>
      sub (reads app Γ Δ e) all && store app all a d f (bit app Γ Δ e)
  | Γ, Δ, a, .log e => !bit app Γ Δ e && !a.raised && !a.gone

/-- Everything a statement reads, for `all`. -/
def allReads : Names → List Data → Stmt → List FieldId
  | _, _, .skip | _, _, .remove => []
  | Γ, Δ, .seq s t => allReads Γ Δ s ++ allReads Γ Δ t
  | Γ, Δ, .letIn e s =>
    reads app Γ Δ e ++ allReads ((bit app Γ Δ e, reads app Γ Δ e) :: Γ) Δ s
  | Γ, Δ, .assign _ e | Γ, Δ, .log e => reads app Γ Δ e
  | Γ, Δ, .ite c s t => reads app Γ Δ c ++ allReads Γ Δ s ++ allReads Γ Δ t
  | Γ, Δ, .change d c s => app.thinned d ++ reads app Γ (d :: Δ) c ++ allReads Γ (d :: Δ) s
  | Γ, Δ, .removeAll d c => app.thinned d ++ reads app Γ (d :: Δ) c
  | Γ, Δ, .add _ vs => vs.flatMap fun (_, e) => reads app Γ Δ e

end Check

def Button.from_ (app : App) (b : Button) : List FieldId :=
  app.thinned b.data ++ reads app [] [b.data] b.guard

def Button.check (app : App) (b : Button) : Bool :=
  let all := b.from_ app ++ allReads app [] [b.data] b.body
  Skimra.check app all (b.from_ app) [] [b.data]
    ⟨bit app [] [b.data] b.guard, false, !(app.thinned b.data).isEmpty, 0⟩ b.body

/-- P006, and P007 for which records there are: a screen shows what its purpose lists. -/
def Shown.check (app : App) (uses : List FieldId) (s : Shown) : Bool :=
  sub (app.thinned s.data) uses && sub (reads app [] [s.data] s.cond) uses
    && sub (reads app [] [s.data] s.value) uses

/-! ## The proof -/

theorem sub_iff {a b : List FieldId} : sub a b = true ↔ ∀ x ∈ a, x ∈ b := by
  simp [sub]

section Proof
variable (op : Nat → Val → Val → Val) (app : App)
-- What the one who looks may know: the fields in the purpose of the screen.
variable (may : List FieldId)

/-- All that decided which records there are is something they may know. -/
def Open (d : Data) : Prop := ∀ x ∈ app.thinned d, x ∈ may

/-- Two stores that look the same to them. -/
structure Same (σ τ : Store) : Prop where
  ids : ∀ d, Open app may d → σ.ids d = τ.ids d
  next : ∀ d, Open app may d → σ.next d = τ.next d
  val : ∀ d, Open app may d → ∀ i f, ((d, f) ∈ app.secret → (d, f) ∈ may) →
    σ.val d i f = τ.val d i f
  log : σ.log = τ.log

variable {app may}

theorem Same.refl (σ : Store) : Same app may σ σ :=
  ⟨fun _ _ => rfl, fun _ _ => rfl, fun _ _ _ _ _ => rfl, rfl⟩

theorem Same.symm {σ τ : Store} (h : Same app may σ τ) : Same app may τ σ :=
  ⟨fun d o => (h.ids d o).symm, fun d o => (h.next d o).symm,
   fun d o i f k => (h.val d o i f k).symm, h.log.symm⟩

theorem Same.trans {σ τ υ : Store} (h : Same app may σ τ) (k : Same app may τ υ) :
    Same app may σ υ :=
  ⟨fun d o => (h.ids d o).trans (k.ids d o), fun d o => (h.next d o).trans (k.next d o),
   fun d o i f m => (h.val d o i f m).trans (k.val d o i f m), h.log.trans k.log⟩

/-- A value they may know: it is open, or everything behind it is something they may know. -/
def Known (may : List FieldId) (b : Bool) (r : List FieldId) : Prop :=
  b = false ∨ ∀ x ∈ r, x ∈ may

/-- Named values that they may know are the same in both. -/
def SameNames (may : List FieldId) (Γ : Names) (ρ₁ ρ₂ : List Val) : Prop :=
  ∀ n, Known may (Γ.getD n (false, [])).1 (Γ.getD n (false, [])).2 → ρ₁.getD n 0 = ρ₂.getD n 0

theorem SameNames.cons {Γ : Names} {ρ₁ ρ₂ : List Val} (h : SameNames may Γ ρ₁ ρ₂)
    {b : Bool} {r : List FieldId} {v w : Val} (k : Known may b r → v = w) :
    SameNames may ((b, r) :: Γ) (v :: ρ₁) (w :: ρ₂) := by
  intro n
  cases n with
  | zero => simpa using k
  | succ n => simpa using h n

/-- The records around the code are ones they may know about. -/
def OpenAll (app : App) (may : List FieldId) (rs : Records) : Prop :=
  ∀ r ∈ rs, Open app may r.1

theorem OpenAll.cons {rs : Records} (h : OpenAll app may rs) {d : Data} (o : Open app may d)
    (i : Id) : OpenAll app may ((d, i) :: rs) := by
  intro r hr
  rcases List.mem_cons.mp hr with rfl | hr
  · exact o
  · exact h r hr

/-- **Values.** What they may know is the same in both stores. -/
theorem eval_same {σ τ : Store} (h : Same app may σ τ) (e : Expr) :
    ∀ {Γ : Names} {ρ₁ ρ₂ : List Val} {rs : Records}, SameNames may Γ ρ₁ ρ₂ →
    OpenAll app may rs →
    Known may (bit app Γ (rs.map (·.1)) e) (reads app Γ (rs.map (·.1)) e) →
    eval op σ ρ₁ rs e = eval op τ ρ₂ rs e := by
  induction e with
  | lit v => intros; rfl
  | mask e => intros; rfl
  | var n =>
    intro Γ ρ₁ ρ₂ rs hn _ k
    exact hn n k
  | field n f =>
    intro Γ ρ₁ ρ₂ rs _ ho k
    simp only [eval]
    cases hr : rs[n]? with
    | none => rfl
    | some r =>
      obtain ⟨d, i⟩ := r
      refine h.val d (ho _ (List.mem_of_getElem? hr)) i f fun s => ?_
      simp [Known, bit, reads, List.getElem?_map, hr, s] at k
      exact k
  | bin k a b iha ihb =>
    intro Γ ρ₁ ρ₂ rs hn ho kn
    simp only [eval]
    rw [iha hn ho, ihb hn ho]
    · rcases kn with kn | kn
      · simp [bit] at kn; exact .inl kn.2
      · exact .inr fun x hx => kn x (by simp [reads, hx])
    · rcases kn with kn | kn
      · simp [bit] at kn; exact .inl kn.1
      · exact .inr fun x hx => kn x (by simp [reads, hx])
  | fold d c v ihc ihv =>
    intro Γ ρ₁ ρ₂ rs hn ho kn
    have od : Open app may d := by
      rcases kn with kn | kn
      · simp [bit] at kn
        intro x hx; rw [kn.1.1] at hx; cases hx
      · exact fun x hx => kn x (by simp [reads, hx])
    have kc : Known may (bit app Γ (d :: rs.map (·.1)) c) (reads app Γ (d :: rs.map (·.1)) c) := by
      rcases kn with kn | kn
      · simp [bit] at kn; exact .inl kn.1.2
      · exact .inr fun x hx => kn x (by simp [reads, hx])
    have kv : Known may (bit app Γ (d :: rs.map (·.1)) v) (reads app Γ (d :: rs.map (·.1)) v) := by
      rcases kn with kn | kn
      · simp [bit] at kn; exact .inl kn.2
      · exact .inr fun x hx => kn x (by simp [reads, hx])
    simp only [eval]
    have hc : ∀ i, eval op σ ρ₁ ((d, i) :: rs) c = eval op τ ρ₂ ((d, i) :: rs) c :=
      fun i => ihc hn (ho.cons od i) kc
    have hv : ∀ i, eval op σ ρ₁ ((d, i) :: rs) v = eval op τ ρ₂ ((d, i) :: rs) v :=
      fun i => ihv hn (ho.cons od i) kv
    simp only [hc, hv, h.ids d od]

/-! ### Changes that they cannot see -/

theorem Same.set_hidden (σ : Store) {d : Data} {i : Id} {f : Nat} {v : Val}
    (h : Open app may d → (d, f) ∈ app.secret ∧ (d, f) ∉ may) :
    Same app may (σ.set d i f v) σ := by
  refine ⟨fun _ _ => rfl, fun _ _ => rfl, fun d' o i' f' k => ?_, rfl⟩
  simp only [Store.set]
  split
  · next e =>
    obtain ⟨rfl, _, rfl⟩ := e
    exact absurd (k (h o).1) (h o).2
  · rfl

theorem Same.keep_hidden (σ : Store) {d : Data} {p : Id → Bool} (h : ¬Open app may d) :
    Same app may (σ.keep d p) σ := by
  refine ⟨fun d' o => ?_, fun _ _ => rfl, fun _ _ _ _ _ => rfl, rfl⟩
  simp only [Store.keep]
  split
  · next e => exact absurd (e ▸ o) h
  · rfl

theorem Same.insert_hidden (σ : Store) {d : Data} {vs : List (Nat × Val)}
    (h : ¬Open app may d) : Same app may (σ.insert d vs) σ := by
  refine ⟨fun d' o => ?_, fun d' o => ?_, fun d' o i f _ => ?_, rfl⟩ <;> simp only [Store.insert] <;>
    split
  · next e => exact absurd (e ▸ o) h
  · rfl
  · next e => exact absurd (e ▸ o) h
  · rfl
  · next e => exact absurd (e.1 ▸ o) h
  · rfl

variable {all from_ : List FieldId}

/-- A stored value that they cannot know goes where they cannot see it. -/
theorem store_hidden {a : Around} {d : Data} {f : Nat} {b : Bool}
    (hp : may ∈ app.purposes ∨ may = []) (h : store app all a d f b = true)
    (hb : b = true ∨ a.led = true) (ha : ¬∀ x ∈ all, x ∈ may) :
    (d, f) ∈ app.secret ∧ (d, f) ∉ may := by
  have hb : (b || a.led) = true := by simpa using hb
  unfold store at h
  split at h
  · next s =>
    refine ⟨by simpa using s, fun m => ?_⟩
    simp only [hb, Bool.not_true, Bool.false_or, List.all_eq_true] at h
    rcases hp with hp | rfl
    · have := h may hp
      simp only [Bool.or_eq_true, Bool.not_eq_true', sub_iff] at this
      rcases this with t | t
      · simp at t; exact t m
      · exact ha t
    · cases m
  · rw [← Bool.not_or, hb] at h; cases h

/-- They may not know why this code runs, or whose record it is about. -/
structure Hidden (app : App) (may all from_ : List FieldId) (a : Around) (Δ : List Data) :
    Prop where
  all : ¬∀ x ∈ all, x ∈ may
  rows : a.decided = true ∨ ¬∀ x ∈ from_, x ∈ may
  why : a.raised = true ∨ a.gone = true ∧ (a.many ≠ 0 ∨ ∀ d ∈ Δ.head?, ¬Open app may d)

theorem Hidden.under {a : Around} {Δ : List Data} (h : Hidden app may all from_ a Δ) (b : Bool) :
    Hidden app may all from_ (a.under b) Δ := by
  refine ⟨h.all, ?_, ?_⟩
  · rcases h.rows with r | r
    · exact .inl (by simp [Around.under, r])
    · exact .inr r
  · rcases h.why with r | r
    · exact .inl (by simp [Around.under, r])
    · exact .inr r

theorem Hidden.inside {a : Around} {Δ : List Data} (h : Hidden app may all from_ a Δ) (b : Bool)
    (d : Data) : Hidden app may all from_ { a.under b with many := a.many + 1 } (d :: Δ) := by
  have u := h.under b
  refine ⟨u.all, u.rows, ?_⟩
  rcases u.why with r | r
  · exact .inl r
  · exact .inr ⟨r.1, .inl (Nat.succ_ne_zero _)⟩

theorem not_open {d : Data} (h : ¬∀ x ∈ from_, x ∈ may) (s : sub from_ (app.thinned d) = true) :
    ¬Open app may d := fun o => h fun x hx => o x (sub_iff.mp s x hx)

/-- **Code that runs for a reason they may not know** changes nothing that they can see. -/
theorem exec_hidden (hp : may ∈ app.purposes ∨ may = []) (s : Stmt) :
    ∀ {Γ : Names} {ρ : List Val} {rs : Records} {a : Around} {σ : Store},
    check app all from_ Γ (rs.map (·.1)) a s = true →
    Hidden app may all from_ a (rs.map (·.1)) →
    Same app may (exec op s ρ rs σ) σ := by
  induction s with
  | skip => intros; exact Same.refl _
  | seq s t ihs iht =>
    intro Γ ρ rs a σ c h
    simp only [check, Bool.and_eq_true] at c
    exact (iht c.2 h).trans (ihs c.1 h)
  | letIn e s ih =>
    intro Γ ρ rs a σ c h
    simp only [check, Bool.and_eq_true] at c
    exact ih c.2 h
  | assign f e =>
    intro Γ ρ rs a σ c h
    cases rs with
    | nil => exact Same.refl _
    | cons r rs =>
      obtain ⟨d, i⟩ := r
      simp only [check, List.map_cons, Bool.and_eq_true] at c
      refine Same.set_hidden σ fun o => store_hidden hp c.2 (.inr ?_) h.all
      rcases h.why with w | ⟨g, w | w⟩
      · simp [Around.led, w]
      · simp [Around.led, g, w]
      · exact absurd o (w d (by simp))
  | ite c s t ihs iht =>
    intro Γ ρ rs a σ k h
    simp only [check, Bool.and_eq_true] at k
    simp only [exec]
    split
    · exact ihs k.1.2 (h.under _)
    · exact iht k.2 (h.under _)
  | change d c s ih =>
    intro Γ ρ rs a σ k h
    simp only [check, Bool.and_eq_true] at k
    simp only [exec]
    generalize (σ.ids d).filter _ = ids
    induction ids generalizing σ with
    | nil => exact Same.refl _
    | cons i ids go =>
      exact go.trans (ih (rs := (d, i) :: rs) k.2 (h.inside _ d))
  | removeAll d c =>
    intro Γ ρ rs a σ k h
    simp only [check, Bool.and_eq_true, Bool.not_eq_true'] at k
    refine Same.keep_hidden σ (not_open ?_ k.1.2)
    rcases h.rows with r | r
    · rw [k.1.1] at r; cases r
    · exact r
  | remove =>
    intro Γ ρ rs a σ k h
    cases rs with
    | nil => exact Same.refl _
    | cons r rs =>
      simp only [check, List.map_cons, Bool.and_eq_true, Bool.not_eq_true'] at k
      refine Same.keep_hidden σ (not_open ?_ k.2)
      rcases h.rows with r | r
      · rw [k.1.2] at r; cases r
      · exact r
  | add d vs =>
    intro Γ ρ rs a σ k h
    simp only [check, Bool.and_eq_true, Bool.not_eq_true'] at k
    refine Same.insert_hidden σ (not_open ?_ k.1.2)
    rcases h.rows with r | r
    · rw [k.1.1] at r; cases r
    · exact r
  | log e =>
    intro Γ ρ rs a σ k h
    simp only [check, Bool.and_eq_true, Bool.not_eq_true'] at k
    rcases h.why with w | w
    · rw [k.1.2] at w; cases w
    · rw [k.2] at w; cases w.1

/-! ### Code that runs in both -/

theorem known_or (may : List FieldId) (b : Bool) (r : List FieldId) :
    Known may b r ∨ b = true ∧ ¬∀ x ∈ r, x ∈ may := by
  by_cases h : ∀ x ∈ r, x ∈ may
  · exact .inl (.inr h)
  · cases b
    · exact .inl (.inl rfl)
    · exact .inr ⟨rfl, h⟩

theorem not_all {r : List FieldId} (h : ¬∀ x ∈ r, x ∈ may) (s : sub r all = true) :
    ¬∀ x ∈ all, x ∈ may := fun k => h fun x hx => k x (sub_iff.mp s x hx)

theorem Same.set_both {σ τ : Store} (h : Same app may σ τ) {d : Data} {i : Id} {f : Nat}
    {v w : Val} (k : v = w ∨ (d, f) ∈ app.secret ∧ (d, f) ∉ may) :
    Same app may (σ.set d i f v) (τ.set d i f w) := by
  rcases k with rfl | k
  · refine ⟨h.ids, h.next, fun d' o i' f' m => ?_, h.log⟩
    simp only [Store.set]
    split
    · rfl
    · exact h.val d' o i' f' m
  · exact ((Same.set_hidden σ fun _ => k).trans h).trans (Same.set_hidden τ fun _ => k).symm

/-- The values of a new record, where those that differ are in fields they cannot see. -/
theorem lookup_same {σ τ : Store} {ρ₁ ρ₂ : List Val} {rs : Records} {d : Data} {f : Nat}
    (m : (d, f) ∈ app.secret → (d, f) ∈ may) :
    ∀ vs : List (Nat × Expr), (∀ v ∈ vs, eval op σ ρ₁ rs v.2 = eval op τ ρ₂ rs v.2 ∨
      (d, v.1) ∈ app.secret ∧ (d, v.1) ∉ may) →
    (vs.map fun (f, e) => (f, eval op σ ρ₁ rs e)).lookup f =
      (vs.map fun (f, e) => (f, eval op τ ρ₂ rs e)).lookup f := by
  intro vs
  induction vs with
  | nil => intros; rfl
  | cons v vs ih =>
    intro k
    obtain ⟨g, e⟩ := v
    have rest := ih fun v hv => k v (List.mem_cons_of_mem _ hv)
    simp only [List.map_cons, List.lookup_cons]
    split
    · next eq =>
      have eq : f = g := by simpa using eq
      subst eq
      rcases k _ (List.mem_cons_self ..) with q | q
      · exact congrArg some q
      · exact absurd (m q.1) q.2
    · exact rest

/-- **Code that runs in both stores**, on the same record, leaves them looking the same. -/
theorem exec_same (hp : may ∈ app.purposes ∨ may = []) (s : Stmt) :
    ∀ {Γ : Names} {ρ₁ ρ₂ : List Val} {rs : Records} {a : Around} {σ τ : Store},
    check app all from_ Γ (rs.map (·.1)) a s = true →
    SameNames may Γ ρ₁ ρ₂ → OpenAll app may rs → Same app may σ τ →
    Same app may (exec op s ρ₁ rs σ) (exec op s ρ₂ rs τ) := by
  induction s with
  | skip => intro _ _ _ _ _ _ _ _ _ _ h; exact h
  | seq s t ihs iht =>
    intro Γ ρ₁ ρ₂ rs a σ τ c hn ho h
    simp only [check, Bool.and_eq_true] at c
    exact iht c.2 hn ho (ihs c.1 hn ho h)
  | letIn e s ih =>
    intro Γ ρ₁ ρ₂ rs a σ τ c hn ho h
    simp only [check, Bool.and_eq_true] at c
    exact ih c.2 (hn.cons fun k => eval_same op h e hn ho k) ho h
  | assign f e =>
    intro Γ ρ₁ ρ₂ rs a σ τ c hn ho h
    cases rs with
    | nil => exact h
    | cons r rs =>
      obtain ⟨d, i⟩ := r
      simp only [check, List.map_cons, Bool.and_eq_true] at c
      refine h.set_both ?_
      rcases known_or may (bit app Γ (d :: rs.map (·.1)) e) (reads app Γ (d :: rs.map (·.1)) e)
        with k | ⟨b, k⟩
      · exact .inl (eval_same op h e hn ho k)
      · exact .inr (store_hidden hp c.2 (.inl b) (not_all k c.1))
  | ite c s t ihs iht =>
    intro Γ ρ₁ ρ₂ rs a σ τ k hn ho h
    simp only [check, Bool.and_eq_true] at k
    rcases known_or may (bit app Γ (rs.map (·.1)) c) (reads app Γ (rs.map (·.1)) c)
      with q | ⟨b, q⟩
    · simp only [exec, eval_same op h c hn ho q]
      split
      · exact ihs k.1.2 hn ho h
      · exact iht k.2 hn ho h
    · have hid : Hidden app may all from_ (a.under (bit app Γ (rs.map (·.1)) c)) (rs.map (·.1)) :=
        ⟨not_all q k.1.1, .inl (by simp [Around.under, b]), .inl (by simp [Around.under, b])⟩
      have one : ∀ (ρ : List Val) (υ : Store), Same app may (exec op (.ite c s t) ρ rs υ) υ := by
        intro ρ υ
        simp only [exec]
        split
        · exact exec_hidden op hp s k.1.2 hid
        · exact exec_hidden op hp t k.2 hid
      exact ((one ρ₁ σ).trans h).trans (one ρ₂ τ).symm
  | change d c s ih =>
    intro Γ ρ₁ ρ₂ rs a σ τ k hn ho h
    have whole := k
    simp only [check, Bool.and_eq_true] at k
    -- Either they may know which records it concerns, or nothing that it does can be seen.
    have cases_ : (Open app may d ∧
        Known may (bit app Γ (d :: rs.map (·.1)) c) (reads app Γ (d :: rs.map (·.1)) c)) ∨
        (!(app.thinned d).isEmpty || bit app Γ (d :: rs.map (·.1)) c) = true ∧
          ¬∀ x ∈ all, x ∈ may := by
      by_cases o : Open app may d
      · rcases known_or may (bit app Γ (d :: rs.map (·.1)) c)
          (reads app Γ (d :: rs.map (·.1)) c) with q | ⟨b, q⟩
        · exact .inl ⟨o, q⟩
        · exact .inr ⟨by simp [b], not_all q k.1.2⟩
      · refine .inr ⟨?_, not_all o k.1.1⟩
        cases e : app.thinned d with
        | nil => exact absurd (fun x hx => by rw [e] at hx; cases hx) o
        | cons => simp
    rcases cases_ with ⟨o, q⟩ | ⟨b, q⟩
    · have same : ∀ i, eval op σ ρ₁ ((d, i) :: rs) c = eval op τ ρ₂ ((d, i) :: rs) c :=
        fun i => eval_same op h c hn (ho.cons o i) q
      simp only [exec, same, h.ids d o]
      generalize (τ.ids d).filter _ = ids
      clear same whole
      induction ids generalizing σ τ with
      | nil => exact h
      | cons i ids go =>
        exact go (ih (rs := (d, i) :: rs) k.2 hn (ho.cons o i) h)
    · have one : ∀ (ρ : List Val) (υ : Store), Same app may (exec op (.change d c s) ρ rs υ) υ := by
        intro ρ υ
        simp only [exec]
        generalize (υ.ids d).filter _ = ids
        induction ids generalizing υ with
        | nil => exact Same.refl _
        | cons i ids go =>
          refine (go _).trans (exec_hidden op hp s (rs := (d, i) :: rs) k.2 ?_)
          exact ⟨q, .inl (by simp only [Around.under, b, Bool.or_true]),
            .inl (by simp only [Around.under, b, Bool.or_true])⟩
      exact ((one ρ₁ σ).trans h).trans (one ρ₂ τ).symm
  | removeAll d c =>
    intro Γ ρ₁ ρ₂ rs a σ τ k hn ho h
    simp only [check, Bool.and_eq_true, Bool.or_eq_true, Bool.not_eq_true'] at k
    by_cases o : Open app may d
    · have q : Known may (bit app Γ (d :: rs.map (·.1)) c) (reads app Γ (d :: rs.map (·.1)) c) := by
        rcases k.2 with q | q
        · exact .inl q
        · exact .inr fun x hx => o x (sub_iff.mp q x hx)
      have same : ∀ i, eval op σ ρ₁ ((d, i) :: rs) c = eval op τ ρ₂ ((d, i) :: rs) c :=
        fun i => eval_same op h c hn (ho.cons o i) q
      refine ⟨fun d' o' => ?_, h.next, h.val, h.log⟩
      simp only [exec, Store.keep, same, h.ids d o, h.ids d' o']
    · exact ((Same.keep_hidden σ o).trans h).trans (Same.keep_hidden τ o).symm
  | remove =>
    intro Γ ρ₁ ρ₂ rs a σ τ k hn ho h
    cases rs with
    | nil => exact h
    | cons r rs =>
      obtain ⟨d, i⟩ := r
      have o : Open app may d := ho _ (List.mem_cons_self ..)
      refine ⟨fun d' o' => ?_, h.next, h.val, h.log⟩
      simp only [exec, Store.keep, h.ids d o, h.ids d' o']
  | add d vs =>
    intro Γ ρ₁ ρ₂ rs a σ τ k hn ho h
    simp only [check, Bool.and_eq_true, List.all_eq_true] at k
    by_cases o : Open app may d
    · have vals : ∀ v ∈ vs, eval op σ ρ₁ rs v.2 = eval op τ ρ₂ rs v.2 ∨
          (d, v.1) ∈ app.secret ∧ (d, v.1) ∉ may := by
        intro v hv
        have kv := k.2 v hv
        rcases known_or may (bit app Γ (rs.map (·.1)) v.2) (reads app Γ (rs.map (·.1)) v.2)
          with q | ⟨b, q⟩
        · exact .inl (eval_same op h v.2 hn ho q)
        · exact .inr (store_hidden hp kv.2 (.inl b) (not_all q kv.1))
      refine ⟨fun d' o' => ?_, fun d' o' => ?_, fun d' o' i f m => ?_, h.log⟩
      · simp only [exec, Store.insert, h.ids d o, h.next d o, h.ids d' o']
      · simp only [exec, Store.insert, h.next d o, h.next d' o']
      · simp only [exec, Store.insert, h.next d o]
        split
        · next e =>
          obtain ⟨rfl, _⟩ := e
          rw [lookup_same op m vs vals]
        · exact h.val d' o' i f m
    · exact ((Same.insert_hidden σ o).trans h).trans (Same.insert_hidden τ o).symm
  | log e =>
    intro Γ ρ₁ ρ₂ rs a σ τ k hn ho h
    simp only [check, Bool.and_eq_true, Bool.not_eq_true'] at k
    refine ⟨h.ids, h.next, h.val, ?_⟩
    simp only [exec, eval_same op h e hn ho (.inl k.1.1), h.log]

/-! ### Buttons and screens -/

theorem press_same (hp : may ∈ app.purposes ∨ may = []) {b : Button} (c : b.check app = true)
    {σ τ : Store} (h : Same app may σ τ) (i : Id) :
    Same app may (press op σ b i) (press op τ b i) := by
  -- Either they may know why the button is there, so that it is there in both or in none, or not.
  have cases_ : (Open app may b.data ∧
      Known may (bit app [] [b.data] b.guard) (reads app [] [b.data] b.guard)) ∨
      Hidden app may (b.from_ app ++ allReads app [] [b.data] b.body) (b.from_ app)
        ⟨bit app [] [b.data] b.guard, false, !(app.thinned b.data).isEmpty, 0⟩ [b.data] := by
    have hid : ∀ x ∈ b.from_ app, x ∉ may →
        (¬∀ x ∈ b.from_ app ++ allReads app [] [b.data] b.body, x ∈ may) ∧
          ¬∀ x ∈ b.from_ app, x ∈ may :=
      fun x hx m => ⟨fun q => m (q x (List.mem_append_left _ hx)), fun q => m (q x hx)⟩
    by_cases o : Open app may b.data
    · rcases known_or may (bit app [] [b.data] b.guard) (reads app [] [b.data] b.guard)
        with q | ⟨q, r⟩
      · exact .inl ⟨o, q⟩
      · obtain ⟨x, r⟩ := Classical.not_forall.mp r
        obtain ⟨hx, m⟩ := Classical.not_imp.mp r
        have h := hid x (List.mem_append_right _ hx) m
        exact .inr ⟨h.1, .inr h.2, .inl q⟩
    · obtain ⟨x, r⟩ := Classical.not_forall.mp o
      obtain ⟨hx, m⟩ := Classical.not_imp.mp r
      have h := hid x (List.mem_append_left _ hx) m
      refine .inr ⟨h.1, .inr h.2, .inr ⟨?_, .inr fun d hd => ?_⟩⟩
      · cases e : app.thinned b.data with
        | nil => rw [e] at hx; cases hx
        | cons => rfl
      · simp at hd; exact hd ▸ o
  rcases cases_ with ⟨o, q⟩ | hid
  · have rows : OpenAll app may [(b.data, i)] := by
      intro r hr; rw [List.mem_singleton.mp hr]; exact o
    have none_ : SameNames may [] [] [] := fun _ _ => rfl
    have g := eval_same op h b.guard (Γ := []) none_ rows q
    simp only [press, g, h.ids _ o]
    split
    · exact exec_same op hp b.body (rs := [(b.data, i)]) c none_ rows h
    · exact h
  · have one : ∀ υ : Store, Same app may (press op υ b i) υ := by
      intro υ
      simp only [press]
      split
      · exact exec_hidden op hp b.body (rs := [(b.data, i)]) c hid
      · exact Same.refl _
    exact ((one σ).trans h).trans (one τ).symm

theorem pressAll_same (hp : may ∈ app.purposes ∨ may = []) (presses : List (Button × Id))
    (c : ∀ p ∈ presses, p.1.check app = true) {σ τ : Store} (h : Same app may σ τ) :
    Same app may (pressAll op σ presses) (pressAll op τ presses) := by
  induction presses generalizing σ τ with
  | nil => exact h
  | cons p ps ih =>
    exact ih (fun q hq => c q (List.mem_cons_of_mem _ hq))
      (press_same op hp (c p (List.mem_cons_self ..)) h p.2)

/-- **The central rule.** Take an app where the check accepts every button, and a screen that it
accepts for the purpose `may`. Start from two stores that differ only in what the purpose does not
list, and press the same buttons in both, in any order and on any screen. Then the screen shows
exactly the same, and the log is the same. So neither can tell which of the two stores it was. -/
theorem no_leak (hp : may ∈ app.purposes ∨ may = []) (presses : List (Button × Id))
    (buttons : ∀ p ∈ presses, p.1.check app = true) (screen : Shown)
    (shown : screen.check app may = true) {σ τ : Store} (start : Same app may σ τ) :
    show_ op (pressAll op σ presses) screen = show_ op (pressAll op τ presses) screen ∧
      (pressAll op σ presses).log = (pressAll op τ presses).log := by
  have h := pressAll_same op hp presses buttons start
  refine ⟨?_, h.log⟩
  simp only [Shown.check, Bool.and_eq_true] at shown
  have o : Open app may screen.data := sub_iff.mp shown.1.1
  have rows : ∀ i, OpenAll app may [(screen.data, i)] := by
    intro i r hr; rw [List.mem_singleton.mp hr]; exact o
  have none_ : SameNames may [] [] [] := fun _ _ => rfl
  have cond := fun i => eval_same op h screen.cond (Γ := []) none_ (rows i)
    (.inr (sub_iff.mp shown.1.2))
  have value := fun i => eval_same op h screen.value (Γ := []) none_ (rows i)
    (.inr (sub_iff.mp shown.2))
  simp only [show_, cond, value, h.ids _ o]

end Proof

/-! ## The rule is not empty

An app with one kind of record: field 0 is protected and field 1 is open. The purpose of the screen
lists nothing. Each button that the check stops really does leak: two stores that differ only in the
protected field show different things afterwards. -/

section Examples

def example_ : App := ⟨[(0, 0)], [[(0, 0)]], fun _ => []⟩
def always : Expr := .lit 1
/-- 0 adds, and everything else compares. -/
def ops : Nat → Val → Val → Val
  | 0, a, b => a + b
  | _, a, b => if a = b then 1 else 0

/-- One record, with this value in the protected field. -/
def one (v : Val) : Store :=
  ⟨fun _ => [0], fun _ => 1, fun d _ f => if d = 0 ∧ f = 0 then v else 0, []⟩

theorem one_same (v w : Val) : Same example_ [] (one v) (one w) := by
  refine ⟨fun _ _ => rfl, fun _ _ => rfl, fun d _ i f m => ?_, rfl⟩
  by_cases h : d = 0 ∧ f = 0
  · obtain ⟨rfl, rfl⟩ := h
    exact absurd (m (by decide)) (by decide)
  · simp [one, h]

def openList : Shown := ⟨0, always, .field 0 1⟩

/-- What the screen and the log give after the button has been pressed. -/
def told (s : Stmt) (v : Val) : List (Id × Val) × List Val :=
  let σ := press ops (one v) ⟨0, always, s⟩ 0
  (show_ ops σ openList, σ.log)

def accepted (s : Stmt) : Bool := Button.check example_ ⟨0, always, s⟩

def isOne : Expr := .bin 1 (.field 0 0) (.lit 1)

example : openList.check example_ [] = true := by decide

-- P002: a protected value in an open field.
example : accepted (.assign 1 (.field 0 0)) = false ∧
    told (.assign 1 (.field 0 0)) 1 ≠ told (.assign 1 (.field 0 0)) 2 := by decide
-- P003: a protected value decides what an open field gets.
example : accepted (.ite isOne (.assign 1 (.lit 5)) .skip) = false ∧
    told (.ite isOne (.assign 1 (.lit 5)) .skip) 1 ≠
      told (.ite isOne (.assign 1 (.lit 5)) .skip) 2 := by decide
-- P003: a protected value decides whether a record is removed, or added.
example : accepted (.ite isOne .remove .skip) = false ∧
    told (.ite isOne .remove .skip) 1 ≠ told (.ite isOne .remove .skip) 2 := by decide
example : accepted (.ite isOne (.add 0 []) .skip) = false ∧
    told (.ite isOne (.add 0 []) .skip) 1 ≠ told (.ite isOne (.add 0 []) .skip) 2 := by decide
-- P007: a protected value decides which records are left.
example : accepted (.removeAll 0 isOne) = false ∧
    told (.removeAll 0 isOne) 1 ≠ told (.removeAll 0 isOne) 2 := by decide
-- P001: a protected value in the log.
example : accepted (.log (.field 0 0)) = false ∧
    told (.log (.field 0 0)) 1 ≠ told (.log (.field 0 0)) 2 := by decide
-- The check also accepts something: a protected field gets another value, and the log a masked one.
example : accepted (.seq (.assign 0 (.bin 0 (.field 0 0) (.lit 1))) (.log (.mask (.field 0 0)))) =
    true := by decide

end Examples
end Skimra

-- Only what Lean itself is built on. `sorryAx` here would mean that a part is not proved.
/-- info: 'Skimra.no_leak' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms Skimra.no_leak
