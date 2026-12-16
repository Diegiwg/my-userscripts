# RedGifs — navegação de posts com ↑/↓

Primeiro userscript do repositório. Atua no feed inicial do RedGifs (`/`), nas abas **For You** e **Trending**.

## O que faz (v0.1.0)

- Intercepta `ArrowUp`/`ArrowDown` **antes** do handler do site (que dá scroll de uma tela no `.previewFeed`).
- Move um "cursor" entre os cards `[data-feed-item-id]` do feed ativo, em ordem visual (linha por linha).
- Centraliza o post selecionado na tela com `scrollIntoView({ behavior: 'smooth', block: 'center' })`.
- Destaca o card selecionado com um anel na cor de destaque do site.
- Ao passar do último card carregado, empurra o feed até o fim para disparar o carregamento infinito e continua a navegação nos cards novos (não "para" no fim).
- Ignora as setas quando você está digitando em um campo ou usando Ctrl/Alt/Meta/Shift.

## Compatibilidade

`@grant none` — funciona em Tampermonkey, Violentmonkey, Greasemonkey e equivalentes, sem depender de APIs `GM_*`.

## Instalação

Instale o arquivo `redgifs-post-nav.user.js` pelo link `raw` do GitHub (depois de publicado) ou abra o arquivo local no gerenciador de userscripts.

```text
https://raw.githubusercontent.com/Diegiwg/my-userscripts/main/redgifs/redgifs-post-nav.user.js
```

## Notas técnicas

O site registra seu próprio listener de setas em `window` (fase `bubble`) e rola `document.querySelector('.previewFeed')`. O script usa um listener em fase `capture` com `preventDefault()` + `stopImmediatePropagation()` para tomar precedência. A seleção inicial usa o card sob o centro da viewport, mesma heurística usada pelo próprio site.
