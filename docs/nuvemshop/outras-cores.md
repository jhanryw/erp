# Nuvemshop — "Outras cores disponíveis" (preparado, NÃO publicado)

Cada cor continua sendo um **produto independente** na loja (nada vira variante). O widget só mostra, na página de um produto, miniaturas dos outros produtos do mesmo **grupo de cores** do ERP, cada uma com link para a página correspondente.

## Como funciona
1. O ERP (`products.color_group_id` → `product_color_groups`) diz quais produtos são do mesmo modelo.
2. `GET /api/public/familia?np=<id do produto na Nuvemshop>&store=<id da loja>` (público, somente leitura) devolve `{ items: [{ color, name, url, image }] }`:
   - acha o produto do ERP pelo id da Nuvemshop (`produto_map`), pega os irmãos ativos do grupo e consulta cada irmão na Nuvemshop (URL, miniatura, estoque);
   - **só inclui** irmãos publicados, com estoque e URL válida; resposta em cache por 5 min;
   - **não expõe** id do ERP, SKU, preço, custo ou quantidade.
3. `GET /api/public/familia/widget.js` entrega o script que desenha a lista. Só usa `textContent` (sem HTML injetado) e falha em silêncio.

## O que NÃO foi feito
- Nada foi publicado na Nuvemshop; o tema não foi alterado; nenhum deploy do ERP.
- O endpoint só funciona depois do deploy do ERP (e depois que o tema chamar o script).

## Procedimento para colocar em produção

### 1) O que publicar no ERP
- Fazer o **deploy normal do ERP** (mesmo processo de sempre) incluindo estes arquivos novos/alterados:
  - `src/app/api/public/familia/route.ts` e `src/app/api/public/familia/widget.js/route.ts` (endpoint e script)
  - `src/services/nuvemshop/familyWidget.service.ts`, `src/services/catalog/productFamilies.ts`, `src/lib/nuvemshop/outrasCoresWidget.ts`
  - `src/middleware.ts` (libera **apenas** `/api/public/familia`), `src/lib/integrations/nuvemshop.ts` (só tipos)
  - `src/services/wholesale/colorGroups.ts` e `ColorGroupsManager.tsx` (tela de grupos melhorada)
- **Sem migration e sem variável obrigatória.** Opcional: `FAMILY_WIDGET_ALLOWED_ORIGINS=https://sualoja.com.br,https://sualoja.mitiendanube.com` (restringe quem pode chamar o endpoint a partir de outro site).
- Pré-requisitos já existentes em produção: `NUVEMSHOP_STORE_ID`/credenciais da integração e `produto_map` com os produtos publicados (110 produtos mapeados, conforme o diagnóstico do banco).
- Após o deploy, conferir **antes** de mexer no tema:
  ```
  curl -s "https://santtorini.qarvon.com/api/public/familia/widget.js" | head -c 120
  curl -s "https://santtorini.qarvon.com/api/public/familia?np=<ID_NUVEMSHOP_DE_UM_PRODUTO_COM_GRUPO>"
  ```
  O primeiro deve devolver JavaScript; o segundo, `{"items":[…]}` com as outras cores (ou `{"items":[]}` se o produto não tiver grupo/irmãos publicados e com estoque).

### 2) Onde inserir o código no tema da Nuvemshop
> **Não foi possível validar o tema real**: a loja pública respondeu `HTTP 423 Locked` às consultas automáticas e não há acesso ao editor do tema. O arquivo exato **precisa ser confirmado por você no painel**.
- Caminho: **Painel da Nuvemshop → Loja virtual/Tema → "Editar código"** (faça antes uma **cópia do tema atual** e teste nela).
- Arquivo: o **template da página de produto**. Nos temas da Nuvemshop (estrutura `templates/`, `snippets/`, `layouts/`), costuma ser `templates/product.tpl`, que pode incluir o formulário de compra a partir de um snippet em `snippets/` (procure o arquivo que contém o botão "Comprar"/"Adicionar ao carrinho" e o seletor de variantes). **Isso é o esperado para a maioria dos temas, mas não foi confirmado no tema da Santtorini.**
- Colar **logo abaixo do botão de compra / seletor de variantes**:

```twig
<div data-outras-cores data-product-id="{{ product.id }}" data-api="https://santtorini.qarvon.com"></div>
<script src="https://santtorini.qarvon.com/api/public/familia/widget.js" defer></script>
```

- `{{ product.id }}` é a forma esperada de obter o id do produto no tema (sintaxe Twig); se o seu tema não preencher o atributo, o script usa `window.LS.product.id`. **A loja é identificada pelo ERP (loja configurada)** — não é preciso informar `store.id`.
- Se o tema usar um mecanismo de segurança (CSP) que bloqueie scripts de outro domínio, será preciso liberar `santtorini.qarvon.com` (sintoma: nada aparece e o console do navegador mostra erro de Content-Security-Policy).

### 3) Como testar com um grupo existente
1. No ERP: **Configurações → Atacado → Cores do mesmo modelo** e escolha um grupo existente (há 13). Anote 2 ou 3 produtos dele que estejam **publicados na Nuvemshop e com estoque**.
2. Abra a página de um desses produtos **no tema de teste/cópia** (ou na loja, depois de publicar).
3. Esperado: bloco **"Outras cores disponíveis"** com miniaturas e nome da cor dos **outros** produtos do grupo; clicar leva à página de cada um. O produto atual **não** aparece.
4. Casos de controle:
   - produto **sem grupo** → nada aparece;
   - um irmão **sem estoque ou oculto** na loja → ele não aparece;
   - **celular e desktop** → a lista quebra em linhas sem criar rolagem horizontal.
5. O resultado pode levar até **5 minutos** para refletir mudanças (cache). Para um teste imediato, use outro produto do grupo ou espere.

### 4) Como desfazer
- **Tema:** remover as duas linhas (ou restaurar a cópia do tema anterior) — a loja volta ao estado original na hora.
- **ERP:** nada precisa ser desfeito; o endpoint inativo não faz nada. Se quiser retirá-lo, reverter o commit do deploy. Os grupos de cores continuam intactos.
- Nenhum dado da loja ou do estoque é alterado por esta funcionalidade (só leitura).

## Limites conhecidos
- O texto do título é "Outras cores disponíveis"; dá para trocar com `data-title="..."` no `<div>`.
- A miniatura é a primeira imagem do produto na Nuvemshop; sem imagem, mostra o nome da cor.
- Se a Nuvemshop falhar ou limitar chamadas (429), o item correspondente some e o restante continua; o cache reduz chamadas.
- O ERP consulta a API da Nuvemshop usando a mesma loja/credencial já configurada para a integração.
- Cores só são identificadas quando o produto tem **uma única** cor entre as variações; caso contrário o rótulo vira o nome do produto.

## Reuso por Mercado Livre e Shopee (futuro)
Os adaptadores podem consultar a família sem conhecer o canal:

```ts
import { getProductFamily, getProductFamilies, getRelatedProducts } from '@/services/catalog/productFamilies'
const family = await getProductFamily(companyId, productId)   // { groupId, name, members[{ productId, name, color, active, wholesaleEnabled }] }
```

`groupId` pode servir de chave de família (ex.: nome genérico/`family_name` do ML). Nada foi publicado nem alterado em anúncios.
