-- NEXOVAX: missing languages in the admin-managed texts (2026-12-23 audit of es/en/fr/ht/pt).
--   * help.faq, help.sellers, help.commissions: Brazilian Portuguese (they showed Spanish in pt).
--   * seo.defaults: French, Haitian Creole and Portuguese.
--   * home.layout: hero badge in fr/pt; the French subtitle held Portuguese text; Creole spelling «pwodwi».
--   * payments.bank_transfer: instructions in en/fr/ht/pt.
-- Spanish and English texts, figures and rules are not changed. Only empty fields are filled, matched by their
-- Spanish text, so anything customised in Admin → Configuración / Portada is kept. Idempotent: publishes a new
-- version only when something changes.

create or replace function pg_temp.nx_publish(p_key text, p_value jsonb) returns void language plpgsql as $$
declare v_cur jsonb; v_id uuid; v_actor uuid;
begin
  select value into v_cur from public.system_setting_values
   where setting_key = p_key and scope_type = 'GLOBAL' and status = 'ACTIVE' order by version_number desc limit 1;
  if v_cur is null or p_value is null or v_cur = p_value then return; end if;
  select u.id into v_actor from public.users u
    join public.user_roles ur on ur.user_id = u.id and ur.revoked_at is null join public.roles r on r.id = ur.role_id
   where r.code in ('SUPER_ADMIN', 'ADMIN') order by u.created_at limit 1;
  if v_actor is null then return; end if;
  insert into public.system_setting_values (setting_key, version_number, scope_type, value, checksum, status, created_by_user_id)
  values (p_key, (select max(version_number) from public.system_setting_values where setting_key = p_key) + 1,
          'GLOBAL', p_value, extensions.digest(p_value::text, 'sha256'), 'DRAFT', v_actor)
  returning id into v_id;
  perform public.activate_system_setting_value(v_id, v_actor, now());
end $$;

-- Adds the keys of p_add that are missing or empty in p_cur.
create or replace function pg_temp.nx_fill(p_cur jsonb, p_add jsonb) returns jsonb language sql as $$
  select p_cur || coalesce((select jsonb_object_agg(k, v) from jsonb_each(p_add) as a(k, v) where coalesce(p_cur ->> k, '') = ''), '{}'::jsonb)
$$;

create or replace function pg_temp.nx_current(p_key text) returns jsonb language sql as $$
  select value from public.system_setting_values
   where setting_key = p_key and scope_type = 'GLOBAL' and status = 'ACTIVE' order by version_number desc limit 1
$$;

do $$
declare
  v_faq jsonb := $nx${"¿Cómo compro en NEXOVAX?": {"qPt": "Como compro na NEXOVAX?", "aPt": "Escolha seu país em «Enviar para», adicione produtos ao carrinho (não é preciso ter conta para isso) e clique em «Finalizar compra». Para pagar, você precisa entrar ou criar sua conta; os produtos do seu carrinho são mantidos. Depois, escolha o endereço de entrega, o envio de cada loja e o método de pagamento."}, "¿Por qué un producto aparece «No disponible» para mi país?": {"qPt": "Por que um produto aparece como «Indisponível» para o meu país?", "aPt": "Cada loja decide para quais países envia e pode limitar isso produto por produto. Se um produto não é enviado para o país que você escolheu em «Enviar para», ele aparece como indisponível e não pode ser pago. A disponibilidade final é confirmada com o endereço de entrega no momento do pagamento."}, "¿Qué métodos de pago aceptan?": {"qPt": "Quais métodos de pagamento vocês aceitam?", "aPt": "Ao finalizar a compra, você verá os métodos ativos: cartão de crédito ou débito, transferência bancária e PayPal quando estiver habilitado. Com transferência, reservamos seus produtos por até 72 horas enquanto validamos o pagamento."}, "¿Cuánto cuesta el envío y cuánto tarda?": {"qPt": "Quanto custa o envio e quanto tempo demora?", "aPt": "Depende da loja, do seu endereço e do pacote. Ao finalizar a compra, você verá as opções disponíveis com preço e prazo estimado: tarifas em tempo real das transportadoras quando a rota permite ou as tarifas do marketplace, e retirada na loja se você estiver no mesmo país. As lojas preparam os pedidos em 1 a 3 dias úteis. Consulte os detalhes na Política de envios."}, "¿Hacen envíos internacionales?": {"qPt": "Vocês fazem envios internacionais?", "aPt": "Sim, para os países disponíveis em «Enviar para». As lojas despacham de diferentes países e, ao finalizar a compra, você verá as opções para o seu endereço. Os impostos de importação, as tarifas e os trâmites alfandegários do país de destino são por conta do comprador, salvo indicação em contrário na finalização da compra."}, "¿Cómo se calculan los impuestos?": {"qPt": "Como os impostos são calculados?", "aPt": "De acordo com o endereço de entrega, aplicamos o imposto sobre o consumo correspondente (sales tax, IVA, VAT, ITBIS…) aos produtos e, quando aplicável, ao envio. Você verá os detalhes antes de confirmar a compra e também no seu recibo."}, "¿Cómo sigo mi pedido y dónde está mi recibo?": {"qPt": "Como acompanho meu pedido e onde está meu recibo?", "aPt": "Em «Minha conta → Pedidos» você verá o status, a transportadora, o código de rastreamento e o histórico de cada envio; os envios com etiqueta são atualizados automaticamente. No pedido, você pode abrir o recibo de compra, com os dados da loja e os descontos aplicados."}, "¿Puedo devolver un producto?": {"qPt": "Posso devolver um produto?", "aPt": "Sim. Todas as lojas seguem a mesma política da NEXOVAX. Solicite a devolução em Minha conta → Pedidos dentro do prazo indicado acima, em «Devoluções», contado a partir da entrega. Se o produto chegou danificado, é diferente, está incompleto ou não corresponde à descrição, a loja paga a etiqueta de devolução. Se você errou o tamanho, a cor ou o modelo ou mudou de ideia, você envia o produto pelo correio e paga o envio de volta. Não há taxa de reposição. Quando a loja recebe e inspeciona o produto, reembolsamos o produto e seus impostos no método de pagamento original; o envio original não é reembolsado. Não fazemos trocas: para outro tamanho ou cor, devolva o produto e faça um novo pedido. Detalhes na Política de devoluções."}, "¿Cómo vendo en NEXOVAX?": {"qPt": "Como vendo na NEXOVAX?", "aPt": "Crie uma conta e complete o cadastro da sua loja com seu país, seu número de identificação fiscal e o endereço de onde você despacha. Sua loja fica ativa na hora. Publique seus produtos, escolha para quais países os envia e comece a vender; se a administração ativar a revisão prévia, seus produtos aparecem quando forem aprovados."}}$nx$::jsonb;
  v_sell jsonb := $nx${"Registra tu tienda": {"titlePt": "Cadastre sua loja", "bodyPt": "Crie uma conta e complete o cadastro da sua loja com seu país, seu número de identificação fiscal e o endereço de onde você despacha. Sua loja fica ativa na hora; só verificamos sua conta de recebimento antes de liberar os saques. Sua razão social e sua identificação fiscal aparecem nos recibos das suas vendas."}, "Publica tus productos": {"titlePt": "Publique seus produtos", "bodyPt": "Adicione fotos, descrição, atributos, variantes, preço, estoque e medidas do pacote. Ao publicar, o produto aparece no catálogo na hora, a menos que a administração tenha ativado a revisão prévia: nesse caso, ele aparece quando for aprovado e, se você editar o conteúdo de um produto publicado, ele volta para revisão."}, "Elige a dónde envías": {"titlePt": "Escolha para onde você envia", "bodyPt": "Em cada produto, em «Destinos de envio», você decide se ele é enviado para todos os destinos da sua loja, só para alguns países ou para todos, exceto alguns. Os compradores dos países excluídos veem o produto como «Indisponível» e não podem pagá-lo."}, "Envía tus pedidos": {"titlePt": "Envie seus pedidos", "bodyPt": "Prepare os pedidos pagos em 1 a 3 dias úteis. Compre a etiqueta no seu painel (o valor é descontado do envio que o cliente pagou) ou despache por conta própria e registre o código de rastreamento: nesse caso, você recebe o que o cliente pagou pelo envio."}, "Devoluciones": {"titlePt": "Devoluções", "bodyPt": "Todas as lojas usam a política de devoluções da NEXOVAX; você não pode definir uma própria. Analise as solicitações, receba e inspecione o produto e, em seguida, o reembolso é emitido. Se a devolução ocorrer por um problema da sua loja (produto danificado, diferente, incompleto ou que não corresponde à descrição), a etiqueta de devolução e o reembolso são descontados do seu saldo; se foi um erro ou uma mudança de ideia do cliente, o cliente paga o envio de volta. Sem taxa de reposição e sem trocas."}}$nx$::jsonb;
  v jsonb; h jsonb;
begin
  v := pg_temp.nx_current('help.faq');
  if jsonb_typeof(v) = 'array' then
    perform pg_temp.nx_publish('help.faq', (select jsonb_agg(pg_temp.nx_fill(i, coalesce(v_faq -> (i ->> 'q'), '{}'::jsonb)) order by n) from jsonb_array_elements(v) with ordinality as x(i, n)));
  end if;

  v := pg_temp.nx_current('help.sellers');
  if jsonb_typeof(v -> 'sections') = 'array' then
    perform pg_temp.nx_publish('help.sellers', jsonb_set(v, '{sections}', (select jsonb_agg(pg_temp.nx_fill(i, coalesce(v_sell -> (i ->> 'title'), '{}'::jsonb)) order by n) from jsonb_array_elements(v -> 'sections') with ordinality as x(i, n))));
  end if;

  v := pg_temp.nx_current('help.commissions');
  if v ->> 'body' like 'La plataforma cobra una comisión por venta sobre el valor de los productos (sin envío ni impuestos), configurada por la administración y visible en tu panel de finanzas.%' then
    perform pg_temp.nx_publish('help.commissions', pg_temp.nx_fill(v, $nx${"bodyPt": "A plataforma cobra uma comissão por venda sobre o valor dos produtos (sem envio nem impostos), configurada pela administração e visível no seu painel de finanças. Os valores de cada pedido passam para o seu saldo disponível depois que o pedido é entregue e o período de retenção é cumprido, desde que não haja uma devolução ou reclamação aberta. Depois, você pode solicitar um saque para a sua conta de recebimento verificada."}$nx$::jsonb));
  end if;

  v := pg_temp.nx_current('seo.defaults');
  if v ->> 'title' = 'Marketplace multivendedor' then
    perform pg_temp.nx_publish('seo.defaults', pg_temp.nx_fill(v, $nx${"titleFr": "Marketplace multi-vendeurs", "titleHt": "Mache ak plizyè vandè", "titlePt": "Marketplace com vários vendedores", "descriptionFr": "Achetez dans des boutiques du monde entier avec un seul panier. Des milliers de produits, plusieurs vendeurs et une plateforme sécurisée.", "descriptionHt": "Achte nan boutik toupatou nan mond lan ak yon sèl panye. Dè milye pwodwi, plizyè vandè ak yon platfòm ki an sekirite.", "descriptionPt": "Compre em lojas do mundo todo com um só carrinho. Milhares de produtos, vários vendedores e uma plataforma segura."}$nx$::jsonb));
  end if;

  v := pg_temp.nx_current('home.layout');
  h := v -> 'hero';
  if h ->> 'subtitle' like '¡COMPRA • VENDE • GANA con NexovaX!%' then
    if h ->> 'subtitleFr' like 'COMPRE • VENDA • GANHE%' then h := h || '{"subtitleFr": ""}'::jsonb; end if;
    h := pg_temp.nx_fill(h, $nx${"badgeFr": "Gagnez dès 0 $ en partageant des liens de produits !", "badgePt": "Comece a ganhar com $0 compartilhando links de produtos!", "subtitleFr": "ACHETEZ • VENDEZ • GAGNEZ avec NexovaX ! Ouvrez votre boutique GRATUITE ou gagnez des commissions en partageant des liens. Sans frais d’inscription ni mensualités, sans recrutement, et votre compte reste actif même si vous êtes inactif !", "subtitlePt": "COMPRE • VENDA • GANHE com a NexovaX! Abra sua loja GRÁTIS ou ganhe comissões compartilhando links de produtos. Sem taxa de cadastro, sem mensalidade, sem precisar recrutar, e sua conta continua ativa mesmo quando você está inativo!"}$nx$::jsonb);
    h := h || jsonb_build_object('badgeHt', replace(coalesce(h ->> 'badgeHt', ''), 'Pwodui', 'Pwodwi'), 'subtitleHt', replace(coalesce(h ->> 'subtitleHt', ''), 'pwodui', 'pwodwi'));
    perform pg_temp.nx_publish('home.layout', jsonb_set(v, '{hero}', h));
  end if;

  v := pg_temp.nx_current('payments.bank_transfer');
  if v ->> 'instructions' = 'Transfiere el monto exacto e incluye la referencia. Tu pedido se confirmará cuando validemos el pago (máx. 72 h).' then
    perform pg_temp.nx_publish('payments.bank_transfer', pg_temp.nx_fill(v, $nx${"instructionsEn": "Transfer the exact amount and include the reference. Your order will be confirmed once we validate the payment (up to 72 h).", "instructionsFr": "Virez le montant exact et indiquez la référence. Votre commande sera confirmée dès que nous aurons validé le paiement (72 h max.).", "instructionsHt": "Voye montan egzak la epi mete referans lan. N ap konfime kòmand ou lè nou fin valide peman an (72 èdtan maksimòm).", "instructionsPt": "Transfira o valor exato e inclua a referência. Seu pedido será confirmado quando validarmos o pagamento (máx. 72 h)."}$nx$::jsonb));
  end if;
end $$;
