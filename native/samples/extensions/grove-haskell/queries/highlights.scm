; Haskell highlights, shortened from tree-sitter-haskell's own queries.
;
; The grammar's queries name nodes through supertypes (`decl/function`,
; `expression/variable`). Those patterns crash the WebAssembly query engine,
; so the plain node names are used here, and the patterns that told two
; supertypes apart (a variable in a pattern from one in an expression) are left
; out. Later patterns win over earlier ones.

; ----------------------------------------------------------------------------
; Parameters and variables
(variable) @variable

(wildcard) @variable

(function
  patterns: (patterns
    (_) @variable.parameter))

(lambda
  (_)+ @variable.parameter
  "->")

; ----------------------------------------------------------------------------
; Literals and comments
(integer) @number

(negation) @number

(float) @number.float

(char) @character

(string) @string

(unit) @string.special.symbol

(comment) @comment

(haddock) @comment.documentation

; ----------------------------------------------------------------------------
; Punctuation
[
  "("
  ")"
  "{"
  "}"
  "["
  "]"
] @punctuation.bracket

[
  ","
  ";"
] @punctuation.delimiter

; ----------------------------------------------------------------------------
; Keywords and operators
[
  "forall"
] @keyword.repeat

(pragma) @keyword.directive

[
  "if"
  "then"
  "else"
  "case"
  "cases"
  "of"
] @keyword.conditional

[
  "import"
  "qualified"
  "module"
] @keyword.import

[
  (operator)
  (constructor_operator)
  (all_names)
  "."
  ".."
  "="
  "|"
  "::"
  "=>"
  "->"
  "<-"
  "\\"
  "`"
  "@"
] @operator

(module
  (module_id) @module)

[
  "where"
  "let"
  "in"
  "class"
  "instance"
  "pattern"
  "data"
  "newtype"
  "family"
  "type"
  "as"
  "hiding"
  "deriving"
  "via"
  "stock"
  "anyclass"
  "do"
  "mdo"
  "rec"
  "infix"
  "infixl"
  "infixr"
] @keyword

; ----------------------------------------------------------------------------
; Functions
(function
  name: (variable) @function)

(signature
  name: (variable) @function)

(signature
  names: (binding_list
    (variable) @function))

(apply
  [
    (variable) @function.call
    (qualified
      (variable) @function.call)
  ])

(infix_id
  [
    (variable) @operator
    (qualified
      (variable) @operator)
  ])

; ----------------------------------------------------------------------------
; Types and constructors
(name) @type

(star) @type

(constructor) @constructor

((constructor) @boolean
  (#any-of? @boolean "True" "False"))

((variable) @boolean
  (#eq? @boolean "otherwise"))

; ----------------------------------------------------------------------------
; Quasi-quotes
(quoter) @function.call

; ----------------------------------------------------------------------------
; Exceptions and debugging
((variable) @keyword.exception
  (#any-of? @keyword.exception
    "error" "undefined" "try" "tryJust" "tryAny" "catch" "catches" "catchJust" "handle" "handleJust"
    "throw" "throwIO" "throwTo" "throwError" "ioError" "mask" "mask_" "uninterruptibleMask"
    "uninterruptibleMask_" "bracket" "bracket_" "bracketOnErrorSource" "finally" "fail"
    "onException" "expectationFailure"))

((variable) @keyword.debug
  (#any-of? @keyword.debug
    "trace" "traceId" "traceShow" "traceShowId" "traceWith" "traceShowWith" "traceStack" "traceIO"
    "traceM" "traceShowM" "traceEvent" "traceEventWith" "traceEventIO" "flushEventLog" "traceMarker"
    "traceMarkerIO"))

; ----------------------------------------------------------------------------
; Fields
(field_name
  (variable) @variable.member)

(import_name
  (name)
  .
  (children
    (variable) @variable.member))
