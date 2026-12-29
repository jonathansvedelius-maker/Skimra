# Code in colour

For whenever Skimra code is shown: on a page, in a presentation, in a post or in Kvasir.

| To show code | Use |
|---|---|
| In a picture | [pictures](pictures), dark and light, twice the size so that they stay sharp |
| On a page | `code.css` and `highlight.js`, as below |
| In Markdown | Write `skimra` after the marks that open the code. [examples.md](examples.md) has all of them |

```html
<link rel="stylesheet" href="code.css">
<script src="highlight.js"></script>
<figure class="skimra">
  <figcaption>laundry.skim</figcaption>
  <pre><code class="language-skimra">data Slot { day: public Date }</code></pre>
</figure>
```

Write `class="skimra light"` on a light page. A build can call `skimraHighlight(source)` and save the HTML, so that the page needs no script. [index.html](index.html) is made that way, and shows every example in both looks.

`public` and `anyone` have a colour that stands out, because they are what somebody who reads the file has to look for.

## Changing an example

The code is in the `.skim` files, and the examples are listed in `build.mjs`. Then run `node brand/code/build.mjs`. Skimra's answers come from the compiler, and `tests/highlight.test.mjs` fails when they are old.

GitHub does not know Skimra, so it shows the code in Markdown without colour. Use a picture there.
