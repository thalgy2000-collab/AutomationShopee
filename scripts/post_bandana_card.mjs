import { saveMessage, updateApproval } from '../agent2-enricher/chat_repository.mjs';
import { emitEvent } from '../agent2-enricher/event_bus.mjs';

async function main() {
  const approvalId = 'approval_publish_BANDANA_BRK_FACES_5M_' + Date.now();
  const cardHtml = `
    <div class="chat-approval-card" id="card-${approvalId}" data-is-fallback="false" style="border-left: 4px solid #10B981; background: rgba(15, 23, 42, 0.95); border: 1px solid rgba(16, 185, 129, 0.35); border-radius: 12px; padding: 14px; margin-top: 8px; box-shadow: 0 4px 14px rgba(0,0,0,0.35);">
      <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; flex-wrap: wrap; gap: 6px;">
        <div style="font-size: 0.76rem; font-weight: 800; color: #34D399; letter-spacing: 0.04em; display: flex; align-items: center; gap: 6px;">
          <span>✋</span> AGUARDANDO VOCÊ • WALL-E (RPA MAGIS5) • ESTRUTURA 1
        </div>
        <span style="font-size: 0.68rem; font-weight: 800; background: #10B981; color: #000; padding: 2px 8px; border-radius: 999px;">5 MODELOS UNIFICADOS</span>
      </div>

      <div style="font-size: 0.92rem; font-weight: 700; color: #F8FAFC; margin-bottom: 8px;">
        Bandana Tubeneck Com Proteção Solar UV50+ Várias Estampas BRK
      </div>

      <div style="font-size: 0.82rem; color: #CBD5E1; line-height: 1.5; margin-bottom: 12px; display: grid; grid-template-columns: 1fr 1fr; gap: 6px; background: rgba(0,0,0,0.25); padding: 10px; border-radius: 8px;">
        <div><strong>SKU Pai:</strong> <code style="color: #38BDF8;">BANDANA_BRK_FACES_5M</code></div>
        <div><strong>Preço Unitário:</strong> R$ 34,90</div>
        <div style="grid-column: span 2;"><strong>Categoria Shopee:</strong> Acessórios de Moda &gt; Bonés, Chapéus e Toucas</div>
        <div><strong>Fotos Coletadas:</strong> 10 fotos (2 por modelo, 1x1)</div>
        <div><strong>Variações (Modelos):</strong> 5 estampas cadastradas</div>
        <div style="grid-column: span 2; font-size: 0.76rem; color: #94A3B8;">
          Estampas: T681 (Big Nose), T676 (CrazySmile), T682 (Old Man), T675 (Diam Smile), T677 (DudeTongue)
        </div>
      </div>

      <div style="display: flex; gap: 8px;">
        <button class="btn-action-primary" style="background: #10B981; border-color: #059669; color: #fff; font-weight: 700; padding: 8px 16px; font-size: 0.82rem; flex: 1; cursor: pointer; border-radius: 6px;" onclick="publishEstrutura1Now('BANDANA_BRK_FACES_5M')">
          ✓ Aprovar e Publicar na Magis5 (Estrutura 1 - 5 Modelos)
        </button>
      </div>
    </div>
  `;

  saveMessage({
    id: approvalId,
    agentId: 'group_room',
    role: 'agent',
    senderId: 'agent3',
    type: 'approval',
    content: '🤖 **Wall-E reportando:** Agrupei os **5 SKUs de bandanas** (`T681, T676, T682, T675, T677`) na **Estrutura 1** sob o SKU Pai `BANDANA_BRK_FACES_5M`. Confira os dados e aprove para publicar no Magis5:',
    metadata: {
      extraHtml: cardHtml,
      sku: 'BANDANA_BRK_FACES_5M',
      isPipelineCheckpoint: true,
      senderId: 'agent3',
      stageState: 'waiting_user',
      startedAt: new Date().toISOString()
    },
    status: 'enviada'
  });

  emitEvent({
    agentId: 'agent3',
    type: 'approval_pending',
    priority: 'URGENT',
    sku: 'BANDANA_BRK_FACES_5M',
    messageId: approvalId,
    title: 'Wall-E • RPA Magis5',
    text: 'Wall-E: anúncio unificado de 5 bandanas (Estrutura 1) pronto para publicar, aprove'
  });

  console.log('Checkpoint approval card created with ID:', approvalId);
}

main().catch(console.error);
