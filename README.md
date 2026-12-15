# My Userscripts

Coleção pessoal de userscripts (Tampermonkey / Violentmonkey / Greasemonkey) para sites que uso. Cada script fica no seu próprio diretório, seguindo o mesmo espírito do [`my-skills`](https://github.com/Diegiwg/my-skills).

## Estrutura

```
<site>/
├── <nome>.user.js   # script principal, com metadados @name/@match/@version
└── README.md         # o que o script faz, como instalar, notas
```

## Convenções

- Arquivos de script terminam em `.user.js` para serem reconhecidos pelos gerenciadores.
- Todo script declara `@name`, `@version`, `@description`, `@author`, `@match` e `@grant` no cabeçalho.
- Prefira `@grant none` quando não precisar de privilégios especiais.
- Mudanças com `feat:` / `fix:` / `docs:` no commit, como em `my-skills`.

## Instalação

Abra a URL `raw` de um `.user.js` e instale no Tampermonkey/Violentmonkey, ou use o link de instalação do script quando existir.

## Scripts

_(nenhum ainda — o primeiro em discussão é para `redgifs.com`)_
