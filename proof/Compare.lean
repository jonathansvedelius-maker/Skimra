import Skimra
/-!
Makes random programs, writes them as Skimra, and says whether the check in the proof accepts them.
`tests/model.rs` gives the same programs to the compiler. `lake env lean --run Compare.lean 300 1`
-/
open Skimra

abbrev Gen := StateM Nat

def pick (n : Nat) : Gen Nat := do
  let s := ((← get) * 6364136223846793005 + 1442695040888963407) % 2 ^ 64
  set s
  return s / 2 ^ 33 % n

def chance (percent : Nat) : Gen Bool := return (← pick 100) < percent

/-! ## An app with three kinds of records, three fields in each -/

def letter (d : Data) : String := ["a", "b", "c"].getD d "x"
def dataName (d : Data) : String := (letter d).toUpper ++ letter d
def fieldName (d : Data) (f : Nat) : String := s!"{letter d}{f}"

/-! ## Skimra text -/

/-- The records around the code, the innermost first: the data, and what `as` calls it. -/
abbrev Named := List (Data × String)

/-- `inSum` is the data that a sum is about. There its fields are written with its name. -/
def text (names : List String) (rs : Named) (inSum : Bool := false) : Expr → String
  | .lit v => toString v
  | .var n => names.getD n "?"
  | .field 0 f => match rs[0]? with
    | some (d, _) => if inSum then s!"{dataName d}.{fieldName d f}" else fieldName d f
    | none => "?"
  | .field n f => match rs[n]? with
    | some (d, r) => s!"{r}.{fieldName d f}"
    | none => "?"
  | .bin k a b =>
    s!"{text names rs inSum a} {["+", "==", "<", "and"].getD k "?"} {text names rs inSum b}"
  | .mask e => s!"mask({text names rs inSum e})"
  | .fold d c v =>
    let c := text names ((d, "?") :: rs) false c
    match v with
    | .lit _ => s!"count({dataName d} where {c})"
    | v => s!"sum({text names ((d, "?") :: rs) true v} where {c})"

def lines (names : List String) (rs : Named) (indent : String) : Stmt → String
  | .skip => ""
  | .seq s t => lines names rs indent s ++ lines names rs indent t
  | .letIn e s =>
    let v := s!"v{names.length}"
    s!"{indent}let {v} = {text names rs false e}\n" ++ lines (v :: names) rs indent s
  | .assign f e => match rs with
    | (d, _) :: _ => s!"{indent}{fieldName d f} = {text names rs false e}\n"
    | [] => "?"
  | .ite c s t =>
    s!"{indent}if {text names rs false c} \{\n" ++ lines names rs (indent ++ "  ") s ++
      s!"{indent}} else \{\n" ++ lines names rs (indent ++ "  ") t ++ s!"{indent}}\n"
  | .change d c s =>
    let r := s!"r{rs.length}"
    s!"{indent}change {dataName d} as {r} where {text names ((d, r) :: rs) false c} \{\n" ++
      lines names ((d, r) :: rs) (indent ++ "  ") s ++ s!"{indent}}\n"
  | .removeAll d c =>
    let r := s!"r{rs.length}"
    s!"{indent}remove {dataName d} as {r} where {text names ((d, r) :: rs) false c}\n"
  | .remove => s!"{indent}remove\n"
  | .add d vs =>
    let vs := vs.map fun (f, e) => s!"{fieldName d f} = {text names rs false e}"
    s!"{indent}add {dataName d} \{ {" ".intercalate vs} }\n"
  | .log e => s!"{indent}log({text names rs false e})\n"

/-! ## Random programs -/

/-- How many names and records there are, and whether a sum can be written here. -/
structure Here where
  names : Nat
  records : Nat
  sums : Bool

instance : Inhabited Expr := ⟨.lit 0⟩
instance : Inhabited Stmt := ⟨.skip⟩

mutual
partial def simple (h : Here) : Gen Expr := do
  match ← pick 10 with
  | 0 | 1 => return .lit (← pick 4)
  | 2 | 3 => if h.names > 0 then return .var (← pick h.names) else return .lit (← pick 4)
  | 4 | 5 => if h.records > 1 then return .field (1 + (← pick (h.records - 1))) (← pick 3)
             else return .field 0 (← pick 3)
  | 6 =>
    if h.sums then
      let inner := { h with records := h.records + 1, sums := false }
      let value ← if ← chance 50 then pure (Expr.lit 1) else pure (Expr.field 0 (← pick 3))
      return .fold (← pick 3) (← condition inner) value
    else return .field 0 (← pick 3)
  | _ => return .field 0 (← pick 3)

partial def number (h : Here) : Gen Expr := do
  if ← chance 25 then return .bin 0 (← simple h) (← simple h) else simple h

partial def condition (h : Here) : Gen Expr := do
  -- The fields of the record come first, so that a condition is about something.
  let one : Gen Expr := do
    let left ← if ← chance 70 then pure (Expr.field 0 (← pick 3)) else simple h
    return .bin (1 + (← pick 2)) left (← simple h)
  if ← chance 20 then return .bin 3 (← one) (← one) else one
end

partial def stmt (h : Here) (depth many : Nat) : Gen Stmt := do
  let block (h : Here) (many : Nat) : Gen Stmt := do
    let first ← stmt h (depth - 1) many
    -- A name lives to the end of its block, so nothing comes after it.
    let last := match first with | .letIn .. => true | _ => false
    if !last && (← chance 30) then return .seq first (← stmt h (depth - 1) many) else return first
  match ← pick (if depth = 0 then 8 else 13) with
  | 0 | 1 | 2 => return .assign (← pick 3) (← number h)
  | 3 => if many = 0 then return .remove else return .assign (← pick 3) (← number h)
  | 4 =>
    if many < 2 then
      return .removeAll (← pick 3) (← condition { h with records := h.records + 1 })
    else return .assign (← pick 3) (← number h)
  | 5 =>
    let first ← number { h with sums := false }
    let values := [(1, ← number h), (2, ← number h)]
    return .add (← pick 3) (if ← chance 50 then (0, first) :: values else values)
  | 6 => return .log (← number h)
  | 7 => return .log (.mask (← simple h))
  | 8 | 9 => return .ite (← condition h) (← block h many) (← block h many)
  | 10 => return .letIn (← number h) (← block { h with names := h.names + 1 } many)
  | _ =>
    if many < 2 then
      let inner := { h with records := h.records + 1 }
      return .change (← pick 3) (← condition inner) (← block inner (many + 1))
    else return .assign (← pick 3) (← number h)

/-! ## Which protected fields decide which records there are -/

abbrev Thinned := List (Data × List FieldId)

def found (app : App) (from_ : List FieldId) : Names → List Data → Stmt → Thinned
  | Γ, Δ, .seq s t => found app from_ Γ Δ s ++ found app from_ Γ Δ t
  | Γ, Δ, .letIn e s => found app from_ ((bit app Γ Δ e, reads app Γ Δ e) :: Γ) Δ s
  | Γ, Δ, .ite _ s t => found app from_ Γ Δ s ++ found app from_ Γ Δ t
  | Γ, Δ, .change d _ s => found app from_ Γ (d :: Δ) s
  | Γ, Δ, .removeAll d c =>
    [(d, from_ ++ if bit app Γ (d :: Δ) c then reads app Γ (d :: Δ) c else [])]
  | _, Δ, .remove => [(Δ.headD 0, from_)]
  | _, _, .add d _ => [(d, from_)]
  | _, _, _ => []

/-- Nine fields, so it has stopped growing after nine rounds. -/
def settle (app : App) (buttons : List Button) : App := Id.run do
  let mut app := app
  for _ in [0:10] do
    let now := app
    let all := buttons.flatMap fun b => found now (b.from_ now) [] [b.data] b.body
    let table := [0, 1, 2].map fun d =>
      (now.thinned d ++ (all.filter (·.1 == d)).flatMap (·.2)).eraseDups
    app := { app with thinned := fun d => table.getD d [] }
  return app

/-- One program, and whether the check accepts it. -/
def program : Gen (String × Bool) := do
  let mut secret : List FieldId := []
  for d in [0, 1, 2] do
    for f in [1, 2] do
      if ← chance (if f = 1 then 90 else 40) then secret := secret ++ [(d, f)]
  if secret.isEmpty then secret := [(0, 1)]
  let mut part : List FieldId := []
  for s in secret do if ← chance 50 then part := part ++ [s]
  if part.isEmpty then part := secret.take 1
  let mut buttons : List Button := []
  for _ in [0:1 + (← pick 3)] do
    let guard ← if ← chance 30 then condition ⟨0, 1, true⟩ else pure (.lit 1)
    buttons := buttons ++ [⟨← pick 3, guard, ← stmt ⟨0, 1, true⟩ 2 0⟩]
  let app := settle ⟨secret, [secret, part], fun _ => []⟩ buttons
  let uses (l : List FieldId) := ", ".intercalate (l.map fun (d, f) => s!"{dataName d}.{fieldName d f}")
  let mut out := "app Trial\n"
  for d in [0, 1, 2] do
    let fields := [0, 1, 2].map fun f =>
      if f = 0 then s!"  {fieldName d f}: Int = 0\n"
      else s!"  {fieldName d f}: {if secret.contains (d, f) then "" else "public "}Int\n"
    out := out ++ s!"data {dataName d} \{\n{String.join fields}}\n"
  out := out ++ s!"purpose Full \{ reason \"Everything that is protected\" uses {uses secret} }\n"
  out := out ++ s!"purpose Part \{ reason \"Some of what is protected\" uses {uses part} }\n"
  out := out ++ "screen All for Full {\n  form Aa\n  form Bb\n  form Cc\n"
  let mut n := 0
  for b in buttons do
    let button := s!"    button \"B{n}\" \{\n{lines [] [(b.data, "r0")] "      " b.body}    }\n"
    let body := match b.guard with
      | .lit _ => button
      | g => s!"    if {text [] [(b.data, "r0")] false g} \{\n{button}    }\n"
    out := out ++ s!"  list {dataName b.data} as r0 \{\n    text {fieldName b.data 0}\n{body}  }\n"
    n := n + 1
  out := out ++ "}\n"
  -- One screen for the smaller purpose, and one without a purpose.
  let mut good := buttons.all (·.check app)
  for (uses, title) in [(part, "Some for Part"), ([], "None")] do
    let d ← pick 3
    let mine := uses.filter (·.1 == d)
    -- What the purpose lists, and what is open. The rest would nearly always be stopped by P006.
    let known := (List.range 3).filter fun f => !secret.contains (d, f) || uses.contains (d, f)
    let field : Gen Expr := do
      if ← chance 5 then return .field 0 (← pick 3)
      return .field 0 (known.getD (← pick known.length) 0)
    let filter ← if ← chance 50 then pure (Expr.lit 1) else
      pure (Expr.bin (1 + (← pick 2)) (← field)
        (← if ← chance 50 then field else pure (Expr.lit (← pick 4))))
    let value ← match ← pick 4 with
      | 0 => pure (Expr.bin 0 (← field) (← field))
      | 1 =>
        let other ← if ← chance 50 then pure (Expr.field 1 0) else pure (Expr.lit 2)
        pure (Expr.fold (← pick 3) (.bin 1 (.field 0 0) other) (.lit 1))
      | _ => pure (Expr.field 0 ((mine.headD (d, 0)).2))
    let head := match filter with | .lit _ => "" | f => s!" where {text [] [(d, "r0")] false f}"
    out := out ++ s!"screen {title} \{ list {dataName d} as r0{head} \{ text {text [] [(d, "r0")] false value} } }\n"
    good := good && Shown.check app uses ⟨d, filter, value⟩
  return (out, good)

def main (args : List String) : IO Unit := do
  let count := (args[0]?.bind String.toNat?).getD 300
  let mut seed := (args[1]?.bind String.toNat?).getD 1
  for _ in [0:count] do
    let ((text, good), next) := program.run seed
    seed := next
    IO.print s!"=== {if good then "accept" else "stop"}\n{text}"
