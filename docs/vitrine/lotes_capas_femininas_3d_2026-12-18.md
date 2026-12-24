# Planejamento de Lotes — Capas Femininas 3D (Busto, Dobras e Cintura)

> **Data:** `18/12/2026` · **Departamento:** Visual & Vitrine (`Web Design`)  
> **Padrão visual definido:** Manequim invisível 3D (`1200×1200`, fundo `#FFFFFF`, ângulo 3/4 com busto feminino tridimensional, sombra anatômica sob os seios, dobras naturais de tecido dry-fit e cintura ampulheta marcada).  
> **Referência piloto:** [00_RESUMO_3_CAPAS_FEMININAS_ANTES_X_DEPOIS.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/capas_femininas_piloto_2026_12_18/00_RESUMO_3_CAPAS_FEMININAS_ANTES_X_DEPOIS.jpg)  
> **Manifesto JSON completo:** [lotes_manifest_2026-12-18.json](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/lotes_manifest_2026-12-18.json)

---

## 1. Resumo Quantitativo do Catálogo Feminino (`142` anúncios)

| Grupo / Destino | Qtd | Critério e Ação Recomendada |
| :--- | :---: | :--- |
| **`LOTE_01` a `LOTE_04` — `2D_CHAPADA` → 3D Feminina (Prioridade Máxima)** | **56** | Capas atuais em mockup **2D frontal chapado** (maior salto visual ao passar para manequim 3D 3/4). |
| **`LOTE_05` a `LOTE_08` — `3D_SUTIL` → Reforço Busto + Fundo Branco** | **47** | Capas já em mockup 3D (`frente` ou `frente + costas`); reforço de busto/dobras e padronização para `#FFFFFF`. |
| **Fila Separada — Anúncios Mistos / Unissex (`Masculina Feminina`)** | **6** | Títulos mistos ou camiseta manga curta (`50216856962`, `42133925548`, `52766743893`, `44033930658`, `58068774656`, `52218785239`) — aguarda decisão antes de aplicar modelagem feminina. |
| **Excluídos — Travados Teste A/B Fotos 3:4 (até `28/12/2026`)** | **7** | `23094244770`, `23399037001`, `23994321817`, `22994487789`, `23499357919`, `58215385756`, `23595161226` *(proibido editar; mais `58216501218` na trava geral)*. |
| **Excluídos — Linha Luva (`ArmorX` / `Fusion` / `Hybrid`)** | **17** | `6` já atualizadas com destaque de luva em `08/12` + `11` demais da linha luva. |
| **Excluídos — Inativos / Sem Estoque** | **9** | `status != 1`, `unlist = true` ou `stock = 0`. |

---

## 2. Mapa dos 8 Lotes de Produção em Massa (`103` itens ativos elegíveis)

| Lote | Tipo de Transformação | Qtd | Vendas acumuladas | Views acumuladas |
| :---: | :--- | :---: | :---: | :---: |
| **`LOTE_01`** | **`2D_CHAPADA` → 3D Feminina (Top Giro)** | **15** | **986** | **7.200** |
| **`LOTE_02`** | `2D_CHAPADA` → 3D Feminina (Giro Médio) | 15 | 63 | 1.512 |
| **`LOTE_03`** | `2D_CHAPADA` → 3D Feminina (Tráfego Orgânico) | 15 | 2 | 705 |
| **`LOTE_04`** | `2D_CHAPADA` → 3D Feminina (Cauda Longa) | 11 | 0 | 93 |
| **`LOTE_05`** | `3D_SUTIL` → Reforço Busto + Fundo `#FFFFFF` (Top Giro) | 12 | 662 | 13.515 |
| **`LOTE_06`** | `3D_SUTIL` → Reforço Busto + Fundo `#FFFFFF` (Giro Médio) | 12 | 38 | 4.693 |
| **`LOTE_07`** | `3D_SUTIL` → Reforço Busto + Fundo `#FFFFFF` (Tráfego) | 12 | 9 | 690 |
| **`LOTE_08`** | `3D_SUTIL` → Reforço Busto + Fundo `#FFFFFF` (Cauda Longa) | 11 | 0 | 308 |

---

## 3. Detalhamento do `LOTE_01` (`15` Itens — Prioridade Máxima)

Prancha visual: [lote_01_prioridade_maxima.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/lote_01_prioridade_maxima.jpg)

| # | ID Shopee | SKU | Vendas | Views | Título |
| :-: | :--- | :--- | :---: | :---: | :--- |
| 01 | `23698072489` | `ALL_C0_FEMININABASICALISA` | 396 | 2.068 | Camisa Camiseta Térmica Feminina Segunda Pele Pescaria Brk Básica Lisa |
| 02 | `22793210442` | `C01367_FULL` | 161 | 280 | Camisa Camiseta Agro Feminina Cowgirl BRK Nossa Senhora Strass |
| 03 | `22194568011` | `C01850BL` | 127 | 1.325 | Camisa Camiseta Feminina Agro Brk Camuflada Verde Long Horn |
| 04 | `22497710923` | `C0574_FULL` | 68 | 19 | Camisa de Pesca Feminina Brk Brasil Fazendeira Patriota Tucunaré UV50+ |
| 05 | `22094577096` | `C01989BL` | 42 | 439 | Camisa Camiseta Feminina Agro Brk Medicina Veterinária Proteção UV |
| 06 | `22993817832` | `C0574` | 38 | 232 | Camisa Camiseta de Pesca Feminina Brk Brasil Tucunaré Traira |
| 07 | `22498218552` | `C01367BL_FULL` | 34 | 34 | Camisa Agro Brk Feminina Nossa Senhora Strass Proteção Solar UV50+ |
| 08 | `58260450949` | `C01367BL` | 19 | 1.193 | Camisa Camiseta Agro Feminina Brk Country Fazenda Nossa Senhora Strass |
| 09 | `20599592648` | `C0574_FULL` | 19 | 43 | Camisa Pesca Feminina Brk Brasil com Proteção UV50+ |
| 10 | `58201980024` | `C01996BL` | 17 | 962 | Camisa Camiseta Feminina Agro Brk Técnico em Agropecuária V2 |
| 11 | `22898635982` | `C02001BL_FULL` | 16 | 186 | Camisa Country Feminina Brk Bandeira Brasil Boiadeira Patriota Rodeio |
| 12 | `23098210395` | `C0574_FULL` | 16 | 36 | Camisa Pesca Preta Feminina Brk Agro Brasil Fazendeira Boiadeira |
| 13 | `22894666136` | `C01023BL_FULL` | 11 | 229 | Camisa Camiseta Agro Feminina Brk Preta Country Básica Boiadeira |
| 14 | `58254374238` | `C01308BL_FULL` | 11 | 110 | Camisa Feminina Agro Proteção Uv50 Brk Nossa Senhora Mãe Aparecida |
| 15 | `19199665923` | `C0671BL` | 11 | 44 | Camisa Camiseta Agro Feminina Brk Fazenda Brasil Azul Proteção UV |

---

## 4. Pranchas de Triagem Visual Completas (`109` elegíveis)
- [triagem_01_001_020.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/pranchas_triagem/triagem_01_001_020.jpg) (`#001`–`#020`)
- [triagem_02_021_040.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/pranchas_triagem/triagem_02_021_040.jpg) (`#021`–`#040`)
- [triagem_03_041_060.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/pranchas_triagem/triagem_03_041_060.jpg) (`#041`–`#060`)
- [triagem_04_061_080.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/pranchas_triagem/triagem_04_061_080.jpg) (`#061`–`#080`)
- [triagem_05_081_100.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/pranchas_triagem/triagem_05_081_100.jpg) (`#081`–`#100`)
- [triagem_06_101_109.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/pranchas_triagem/triagem_06_101_109.jpg) (`#101`–`#109`)
