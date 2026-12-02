/* ============================================================
   ui/node-picker.js — Selector de nodos interactivo con conectores
   y líneas magnéticas ("Magnetic Snap & Connect")
   Expone: CYBER.NodePicker
   ============================================================ */
(function (CYBER) {
  'use strict';

  var SNAP_RADIUS = 42; // Radio en px para atracción magnética
  var TECHNIQUE_ICONS = {
    puntillismo: '⠿',
    rayado: '╱',
    superposicion: '▤',
    achurado: '▨',
    esfumado: '◌',
    trama: '▦',
    garabateo: '〰',
    difumado: '◍',
    escalonado: '⇵',
    esgrafiado: '◒',
    circulismo: '◎'
  };

  function getTechniqueIcon(label) {
    const key = String(label || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    return TECHNIQUE_ICONS[key] || '✦';
  }

  function createSmoothPath(startX, startY, endX, endY, bend) {
    const dx = endX - startX;
    const dy = endY - startY;
    const distance = Math.hypot(dx, dy) || 1;
    const controlX = (startX + endX) / 2 - dy / distance * bend;
    const controlY = (startY + endY) / 2 + dx / distance * bend;
    return 'M' + startX.toFixed(1) + ',' + startY.toFixed(1) +
      ' Q' + controlX.toFixed(1) + ',' + controlY.toFixed(1) +
      ' ' + endX.toFixed(1) + ',' + endY.toFixed(1);
  }

  /**
   * NodePicker
   * @param {object} opts
   */
  function NodePicker(opts) {
    this.opts = Object.assign({
      hiddenName: 'field',
      items: [],
      selected: [],
      centerLabel: 'CENTRO',
      centerIcon: '◆',
      variant: 'tech',
      onCustomAdd: null,
      onCountChange: null
    }, opts || {});

    /* Normalizar lista de seleccionados */
    this.selected = (this.opts.selected || []).map(function (s) {
      return String(s).trim();
    }).filter(Boolean);

    /* Garantizar que todos los seleccionados existan en la lista de items */
    const itemMap = {};
    (this.opts.items || []).forEach(function (it) {
      if (it && typeof it === 'string') itemMap[it.toLowerCase()] = it.trim();
    });
    this.selected.forEach(function (sel) {
      if (!itemMap[sel.toLowerCase()]) itemMap[sel.toLowerCase()] = sel;
    });
    this.items = Object.values(itemMap);

    this.nodes       = [];   // { label, x, y, el, connectorEl, lineEl, hasCustomPos }
    this.corePorts   = [];   // puertos del núcleo, uno por etiqueta
    this.hiddenEl    = null;
    this.svgEl       = null;
    this.root        = null;
    this.coreEl      = null;
    this.corePortsEl = null;
    this.counterEl   = null;

    /* Estado de arrastre de cable magnético */
    this._wiring     = null; // { fromType: 'node'|'core', fromNode, startX, startY, snappedTarget, wirePath, wireHead }
    /* Estado de arrastre de posición de nodo */
    this._dragNode   = null; // { nodeData, startX, startY, origX, origY, moved }

    this._built      = false;
    this._ro         = null;

    this._boundMove  = this._onMouseMove.bind(this);
    this._boundUp    = this._onMouseUp.bind(this);
  }

  /* Distribución radial balanceada */
  NodePicker.prototype._layout = function (count, cx, cy, radiusX, radiusY) {
    const positions = [];
    if (count === 0) return positions;
    const startAngle = -Math.PI / 2;
    for (let i = 0; i < count; i++) {
      const angle = startAngle + (i / count) * Math.PI * 2;
      positions.push({
        x: cx + Math.cos(angle) * radiusX,
        y: cy + Math.sin(angle) * radiusY
      });
    }
    return positions;
  };

  /* Construye el elemento raíz del selector */
  NodePicker.prototype.build = function () {
    const self = this;
    const root = document.createElement('div');
    root.className = 'np-root np-root--' + this.opts.variant;
    this.root = root;

    /* Hidden input para el formulario */
    const hidden = document.createElement('input');
    hidden.type  = 'hidden';
    hidden.name  = this.opts.hiddenName;
    hidden.value = this.selected.join(', ');
    this.hiddenEl = hidden;
    root.appendChild(hidden);

    /* SVG para renderizar las líneas de conexión fijas y el cable magnético dinámico */
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'np-svg');
    svg.setAttribute('aria-hidden', 'true');
    this.svgEl = svg;

    /* Capa de aristas permanentes */
    const linesG = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    linesG.setAttribute('class', 'np-lines');
    this.linesG = linesG;
    svg.appendChild(linesG);

    /* Capa de cable magnético en vivo (durante arrastre) */
    const wireG = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    wireG.setAttribute('class', 'np-wire-live-layer');
    this.wireG = wireG;
    svg.appendChild(wireG);

    root.appendChild(svg);

    /* Contenedor de nodos DOM */
    const nodesArea = document.createElement('div');
    nodesArea.className = 'np-nodes-area';
    this.nodesArea = nodesArea;
    root.appendChild(nodesArea);

    /* ---- Nodo central (core) ---- */
    const coreEl = document.createElement('div');
    coreEl.className = 'np-node np-node--core';
    coreEl.innerHTML =
      '<div class="np-core-ports" aria-hidden="true"></div>' +
      '<div class="np-core-center" title="Nodo central de la obra.">' +
        '<span class="np-core-icon">' + this.opts.centerIcon + '</span>' +
        '<span class="np-core-label">' + this.opts.centerLabel + '</span>' +
      '</div>';
    this.coreEl = coreEl;
    this.corePortsEl = coreEl.querySelector('.np-core-ports');
    nodesArea.appendChild(coreEl);

    /* Barra de herramientas / contador superior */
    const bar = document.createElement('div');
    bar.className = 'np-bar';
    const counter = document.createElement('span');
    counter.className = 'np-counter';
    this.counterEl = counter;
    this._updateCounter();

    const quickActions = document.createElement('div');
    quickActions.className = 'np-bar-actions';

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'np-btn-text';
    clearBtn.textContent = 'Desconectar todos';
    clearBtn.title = 'Desconectar todos los nodos';
    clearBtn.addEventListener('click', function (e) {
      e.preventDefault();
      self.disconnectAll();
    });

    quickActions.appendChild(clearBtn);
    bar.appendChild(counter);
    bar.appendChild(quickActions);
    root.appendChild(bar);

    /* Construir nodos de etiquetas */
    this.items.forEach(function (label) {
      self._addNode(label, false);
    });

    /* Listeners globales para arrastre de cables y nodos */
    window.addEventListener('mousemove', this._boundMove);
    window.addEventListener('mouseup', this._boundUp);

    this._built = true;

    /* Adaptación con ResizeObserver */
    if (typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(function () {
        self._relayout();
      });
      this._ro.observe(root);
    } else {
      setTimeout(function () { self._relayout(); }, 50);
    }

    return root;
  };

  /* Añade un nodo de etiqueta con su conector en la orilla */
  NodePicker.prototype._addNode = function (label, isNew) {
    const self = this;
    const lower = label.toLowerCase();
    const isOn = this.selected.some(function (s) { return s.toLowerCase() === lower; });

    const el = document.createElement('div');
    el.className = 'np-node np-node--item' + (isOn ? ' is-on' : '') + (isNew ? ' np-node--new' : '');
    el.setAttribute('data-label', label);
    el.setAttribute('role', 'button');
    el.setAttribute('tabindex', '0');
    el.setAttribute('aria-label', label);
    el.setAttribute('aria-pressed', String(isOn));

    el.addEventListener('mouseenter', function () {
      el.classList.add('is-label-visible');
    });
    el.addEventListener('mouseleave', function () {
      el.classList.remove('is-label-visible');
    });
    el.addEventListener('focus', function () {
      el.classList.add('is-label-visible');
    });
    el.addEventListener('blur', function () {
      el.classList.remove('is-label-visible');
    });

    el.innerHTML =
      '<div class="np-connector np-connector--edge" title="Conectar o desconectar técnica">' +
        '<span class="np-connector-socket"></span>' +
        '<span class="np-connector-halo"></span>' +
      '</div>' +
      '<span class="np-node-icon" aria-hidden="true">' + getTechniqueIcon(label) + '</span>';

    const connectorEl = el.querySelector('.np-connector');
    const labelEl = document.createElement('span');
    labelEl.className = 'np-node-label';
    labelEl.textContent = label;
    labelEl.setAttribute('aria-hidden', 'true');
    el.appendChild(labelEl);

    const corePort = document.createElement('span');
    corePort.className = 'np-core-port';
    corePort.setAttribute('data-label', label);
    corePort.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      self._startWiringFromCore(e, corePort);
    });
    this.corePortsEl.appendChild(corePort);
    this.corePorts.push(corePort);

    /* Línea conectora permanente */
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    line.setAttribute('class', 'np-line' + (isOn ? ' is-on' : ''));
    line.setAttribute('d', 'M0,0');
    this.linesG.appendChild(line);

    const nodeData = {
      label: label,
      x: 0,
      y: 0,
      el: el,
      connectorEl: connectorEl,
      corePortEl: corePort,
      lineEl: line,
      hasCustomPos: false
    };

    el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        self.toggleNode(nodeData);
      }
    });

    /* Iniciar arrastre de CABLE MAGNÉTICO desde el conector en la orilla */
    connectorEl.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      self._startWiringFromNode(e, nodeData);
    });

    /* Clic en el conector: si ya está conectado, desconectar o alternar */
    connectorEl.addEventListener('click', function (e) {
      e.stopPropagation();
      self.toggleNode(nodeData);
    });

    /* Clic en el cuerpo de la etiqueta: alternar si no hubo arrastre */
    el.addEventListener('click', function (e) {
      if (self._dragNode && self._dragNode.moved) return;
      e.stopPropagation();
      self.toggleNode(nodeData);
    });

    /* Arrastrar la posición del nodo (cuerpo de la etiqueta) */
    el.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      if (e.target.closest('.np-connector')) return; // ignorar si hizo clic en el conector
      e.preventDefault();
      el.classList.add('is-dragging');
      self._dragNode = {
        nodeData: nodeData,
        startX: e.clientX,
        startY: e.clientY,
        origX: nodeData.x,
        origY: nodeData.y,
        moved: false
      };
    });

    this.nodesArea.appendChild(el);
    this.nodes.push(nodeData);
    return nodeData;
  };

  /* Obtiene coordenadas absolutas relativas al lienzo np-root */
  NodePicker.prototype._getRelativeCenter = function (element) {
    if (!element || !this.root) return { x: 0, y: 0 };
    const rootRect = this.root.getBoundingClientRect();
    const elRect   = element.getBoundingClientRect();
    return {
      x: (elRect.left + elRect.width / 2) - rootRect.left,
      y: (elRect.top + elRect.height / 2) - rootRect.top
    };
  };

  /* Inicia el arrastre de cable magnético desde una etiqueta */
  NodePicker.prototype._startWiringFromNode = function (e, nodeData) {
    const pt = this._getRelativeCenter(nodeData.connectorEl);
    this._startWiring({
      fromType: 'node',
      fromNode: nodeData,
      startX: pt.x,
      startY: pt.y,
      currentX: pt.x,
      currentY: pt.y
    });
  };

  /* Inicia el arrastre de cable magnético desde el núcleo central */
  NodePicker.prototype._startWiringFromCore = function (e, portEl) {
    const pt = this._getRelativeCenter(portEl || this.coreEl);
    this._startWiring({
      fromType: 'core',
      fromPort: portEl,
      startX: pt.x,
      startY: pt.y,
      currentX: pt.x,
      currentY: pt.y
    });
  };

  /* Inicializa la línea viva magnética */
  NodePicker.prototype._startWiring = function (wiringData) {
    this.root.classList.add('is-wiring');

    /* Crear ruta viva SVG */
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('class', 'np-wire-live');
    this.wireG.appendChild(path);

    /* Cabezal magnético con brillo */
    const head = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    head.setAttribute('class', 'np-wire-head');
    head.setAttribute('r', '6');
    this.wireG.appendChild(head);

    wiringData.wirePath = path;
    wiringData.wireHead = head;
    wiringData.snappedTarget = null;
    this._wiring = wiringData;
  };

  /* Conectar o desconectar un nodo */
  NodePicker.prototype.toggleNode = function (nd) {
    const isOn = !nd.el.classList.contains('is-on');
    this.setNodeConnected(nd, isOn);
  };

  /* Establece explícitamente el estado conectado de un nodo */
  NodePicker.prototype.setNodeConnected = function (nd, isOn) {
    nd.el.classList.toggle('is-on', isOn);
    nd.el.setAttribute('aria-pressed', String(isOn));
    nd.lineEl.classList.toggle('is-on', isOn);
    nd.lineEl.classList.remove('is-hover');

    if (isOn) {
      /* Efecto de destello magnético al conectarse */
      nd.el.classList.add('is-just-connected');
      setTimeout(function () { nd.el.classList.remove('is-just-connected'); }, 400);
    }

    const lower = nd.label.toLowerCase();
    this.selected = this.selected.filter(function (s) {
      return s.toLowerCase() !== lower;
    });
    if (isOn) {
      this.selected.push(nd.label);
    }
    this._updateLine(nd);
    this._sync();
  };

  /* Desconectar todos los nodos */
  NodePicker.prototype.disconnectAll = function () {
    const self = this;
    this.selected = [];
    this.nodes.forEach(function (nd) {
      nd.el.classList.remove('is-on');
      nd.el.setAttribute('aria-pressed', 'false');
      nd.lineEl.classList.remove('is-on');
      self._updateLine(nd);
    });
    this._sync();
  };

  /* Añadir nodo personalizado */
  NodePicker.prototype.addCustomNode = function (label, connectImmediately) {
    const lower = label.toLowerCase();
    const existing = this.nodes.find(function (nd) {
      return nd.label.toLowerCase() === lower;
    });
    if (existing) {
      if (connectImmediately && !existing.el.classList.contains('is-on')) {
        this.setNodeConnected(existing, true);
      }
      return existing;
    }

    if (!this.items.some(function (it) { return it.toLowerCase() === lower; })) {
      this.items.push(label);
    }

    const nd = this._addNode(label, true);
    if (connectImmediately) {
      this.setNodeConnected(nd, true);
    }
    this._relayout();

    if (this.opts.onCustomAdd) {
      this.opts.onCustomAdd(label);
    }
    return nd;
  };

  /* Sincronización del input y contador */
  NodePicker.prototype._sync = function () {
    if (this.hiddenEl) {
      this.hiddenEl.value = this.selected.join(', ');
    }
    this._updateCounter();
    if (this.opts.onCountChange) {
      this.opts.onCountChange(this.selected.length, this.selected);
    }
  };

  NodePicker.prototype._updateCounter = function () {
    if (!this.counterEl) return;
    const count = this.selected.length;
    this.counterEl.textContent = count === 0
      ? '0 nodos conectados'
      : (count === 1 ? '1 nodo conectado' : count + ' nodos conectados');
    this.counterEl.classList.toggle('has-selection', count > 0);
  };

  /* Actualiza orientación del conector en la orilla para que siempre mire hacia el centro */
  NodePicker.prototype._updateNodeDockSide = function (nd, cx) {
    if (!nd || !nd.el) return;
    const isLeftOfCenter = nd.x < cx;
    nd.el.classList.toggle('np-dock-right', isLeftOfCenter);
    nd.el.classList.toggle('np-dock-left', !isLeftOfCenter);

    const cy = (this.root ? this.root.offsetHeight : 380) / 2 + 12;
    const towardX = cx - nd.x;
    const towardY = cy - nd.y;
    const distance = Math.hypot(towardX, towardY) || 1;
    nd.connectorEl.style.left = (50 + towardX / distance * 50) + '%';
    nd.connectorEl.style.top = (50 + towardY / distance * 50) + '%';
    nd.connectorEl.style.right = 'auto';
  };

  /* Coloca el puerto central frente al conector de cada nodo satélite */
  NodePicker.prototype._updateCorePort = function (nd, cx, cy) {
    if (!nd || !nd.corePortEl) return;
    const angle = Math.atan2(nd.y - cy, nd.x - cx);
    nd.corePortEl.style.left = (50 + Math.cos(angle) * 50) + '%';
    nd.corePortEl.style.top = (50 + Math.sin(angle) * 50) + '%';
  };

  /* Recalcula posiciones radiales */
  NodePicker.prototype._relayout = function () {
    const self = this;
    if (!this.root || !this.coreEl) return;

    const W = this.root.offsetWidth || 600;
    const H = this.root.offsetHeight || 380;
    const cx = W / 2;
    const cy = H / 2 + 12;

    /* Posicionar nodo central */
    this.coreEl.style.left = cx + 'px';
    this.coreEl.style.top  = cy + 'px';
    this.coreEl.style.transform = 'translate(-50%, -50%)';

    const count = this.nodes.length;
    const radiusX = Math.max(0, Math.min(cx - 36, count * 13));
    const radiusY = Math.max(0, Math.min(cy - 84, count * 11));

    const positions = this._layout(count, cx, cy, radiusX, radiusY);
    this.nodes.forEach(function (nd, i) {
      if (!nd.hasCustomPos && positions[i]) {
        nd.x = positions[i].x;
        nd.y = positions[i].y;
      }
      self._updateNodeDockSide(nd, cx);
      self._updateCorePort(nd, cx, cy);
      nd.el.style.left = nd.x + 'px';
      nd.el.style.top  = nd.y + 'px';
      nd.el.style.transform = 'translate(-50%, -50%)';
      self._updateLine(nd);
    });

    if (this.svgEl) {
      this.svgEl.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    }
  };

  /* Dibuja el segmento entre el conector del nodo y el núcleo */
  NodePicker.prototype._updateLine = function (nd) {
    if (!this.coreEl || !this.root) return;
    const W = this.root.offsetWidth  || 600;
    const H = this.root.offsetHeight || 380;
    const cx = W / 2;
    const cy = H / 2 + 12;

    /* Alinear ambos conectores con la dirección radial del nodo */
    this._updateNodeDockSide(nd, cx);
    this._updateCorePort(nd, cx, cy);

    /* Obtener coordenadas precisas del conector en la orilla */
    const connPos = this._getRelativeCenter(nd.connectorEl);
    let x1 = connPos.x;
    let y1 = connPos.y;

    /* Fallback si no está aún renderizado */
    if (x1 === 0 && y1 === 0) {
      const towardX = cx - nd.x;
      const towardY = cy - nd.y;
      const distance = Math.hypot(towardX, towardY) || 1;
      const radius = (nd.el.offsetWidth || 68) / 2;
      x1 = nd.x + towardX / distance * radius;
      y1 = nd.y + towardY / distance * radius;
    }

    /* Usar el puerto central visible como ancla de la línea */
    const corePos = this._getRelativeCenter(nd.corePortEl);
    const angle = Math.atan2(y1 - cy, x1 - cx);
    const coreRadius = 21.5;
    const x2 = corePos.x || cx + Math.cos(angle) * coreRadius;
    const y2 = corePos.y || cy + Math.sin(angle) * coreRadius;

    const bend = Math.min(12, Math.hypot(x1 - x2, y1 - y2) * 0.04) *
      (this.nodes.indexOf(nd) % 2 === 0 ? 1 : -1);
    const d = createSmoothPath(x2, y2, x1, y1, bend);
    nd.lineEl.setAttribute('d', d);
  };

  /* Manejo de movimiento: Arrastre de posición de nodo o arrastre de cable magnético */
  NodePicker.prototype._onMouseMove = function (e) {
    const rootRect = this.root ? this.root.getBoundingClientRect() : null;
    if (!rootRect) return;

    /* 1. Arrastre de posición física de nodo */
    if (this._dragNode) {
      const d = this._dragNode;
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;

      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        d.moved = true;
      }

      const nd = d.nodeData;
      const W = this.root.offsetWidth  || 600;
      const H = this.root.offsetHeight || 380;
      const cx = W / 2;
      const cy = H / 2 + 12;

      nd.x = Math.max(50, Math.min(W - 50, d.origX + dx));
      nd.y = Math.max(40, Math.min(H - 55, d.origY + dy));
      nd.hasCustomPos = true;

      this._updateNodeDockSide(nd, cx);
      this._updateCorePort(nd, cx, cy);

      nd.el.style.left = nd.x + 'px';
      nd.el.style.top  = nd.y + 'px';
      this._updateLine(nd);
      return;
    }

    /* 2. Arrastre de cable magnético en vivo */
    if (this._wiring) {
      const w = this._wiring;
      const curX = e.clientX - rootRect.left;
      const curY = e.clientY - rootRect.top;

      let targetX = curX;
      let targetY = curY;
      let snapped = null;

      /* Si se jala desde una etiqueta: buscar atracción hacia el núcleo central */
      if (w.fromType === 'node') {
        const coreCenter = this._getRelativeCenter(this.coreEl);
        const distToCore = Math.hypot(curX - coreCenter.x, curY - coreCenter.y);

        /* Si el puntero se acerca a la zona magnética del núcleo (radio 65px) */
        if (distToCore <= SNAP_RADIUS + 35) {
          /* Ajustar magnéticamente al borde del núcleo */
          const angle = Math.atan2(curY - coreCenter.y, curX - coreCenter.x);
          targetX = coreCenter.x + Math.cos(angle) * 33;
          targetY = coreCenter.y + Math.sin(angle) * 33;
          snapped = { type: 'core', element: this.coreEl, targetX: targetX, targetY: targetY };
        }
      } else if (w.fromType === 'core') {
        /* Si se jala desde el núcleo: buscar atracción magnética hacia los conectores de las etiquetas */
        let closestDist = Infinity;
        let closestNode = null;
        let closestPos  = null;

        for (let i = 0; i < this.nodes.length; i++) {
          const nd = this.nodes[i];
          const pos = this._getRelativeCenter(nd.connectorEl);
          const dist = Math.hypot(curX - pos.x, curY - pos.y);
          if (dist < closestDist) {
            closestDist = dist;
            closestNode = nd;
            closestPos  = pos;
          }
        }

        if (closestDist <= SNAP_RADIUS && closestNode) {
          targetX = closestPos.x;
          targetY = closestPos.y;
          snapped = { type: 'node', node: closestNode, targetX: targetX, targetY: targetY };
        }
      }

      /* Gestión visual del estado "Atracción magnética activada" */
      if (snapped && !w.snappedTarget) {
        /* Entró al campo magnético */
        if (snapped.type === 'core') {
          this.coreEl.classList.add('is-magnetic-snap');
        } else if (snapped.type === 'node') {
          snapped.node.el.classList.add('is-magnetic-snap');
        }
        w.wirePath.classList.add('is-magnetic-snapped');
        w.wireHead.classList.add('is-magnetic-snapped');
      } else if (!snapped && w.snappedTarget) {
        /* Salió del campo magnético */
        this.coreEl.classList.remove('is-magnetic-snap');
        this.nodes.forEach(function (nd) { nd.el.classList.remove('is-magnetic-snap'); });
        w.wirePath.classList.remove('is-magnetic-snapped');
        w.wireHead.classList.remove('is-magnetic-snapped');
      }

      w.snappedTarget = snapped;

      /* Mantener el cable magnético suave mientras se arrastra */
      const x1 = w.startX;
      const y1 = w.startY;
      const bend = Math.min(12, Math.hypot(targetX - x1, targetY - y1) * 0.04);
      const d = createSmoothPath(x1, y1, targetX, targetY, bend);

      w.wirePath.setAttribute('d', d);
      w.wireHead.setAttribute('cx', targetX.toFixed(1));
      w.wireHead.setAttribute('cy', targetY.toFixed(1));
    }
  };

  /* Fin de arrastre */
  NodePicker.prototype._onMouseUp = function () {
    /* 1. Finalizar arrastre de posición de nodo */
    if (this._dragNode) {
      this._dragNode.nodeData.el.classList.remove('is-dragging');
      this._dragNode = null;
    }

    /* 2. Finalizar arrastre de cable magnético */
    if (this._wiring) {
      const w = this._wiring;
      this.root.classList.remove('is-wiring');
      this.coreEl.classList.remove('is-magnetic-snap');
      this.nodes.forEach(function (nd) { nd.el.classList.remove('is-magnetic-snap'); });

      /* Si se soltó dentro de una zona de atracción magnética */
      if (w.snappedTarget) {
        if (w.fromType === 'node') {
          /* Se conectó la etiqueta al núcleo central */
          this.setNodeConnected(w.fromNode, true);
        } else if (w.fromType === 'core' && w.snappedTarget.type === 'node') {
          /* Se conectó el núcleo central a una etiqueta */
          this.setNodeConnected(w.snappedTarget.node, true);
        }
      }

      /* Remover cable vivo */
      if (w.wirePath && w.wirePath.parentNode) {
        w.wirePath.parentNode.removeChild(w.wirePath);
      }
      if (w.wireHead && w.wireHead.parentNode) {
        w.wireHead.parentNode.removeChild(w.wireHead);
      }

      this._wiring = null;
    }
  };

  /* Reemplaza items dinámicamente y preserva estado */
  NodePicker.prototype.resetItems = function (newItems) {
    const self = this;
    this.items = (newItems || []).slice();
    this.selected = [];
    this.nodes = [];
    if (this.linesG) {
      while (this.linesG.firstChild) this.linesG.removeChild(this.linesG.firstChild);
    }
    if (this.nodesArea) {
      Array.from(this.nodesArea.children).forEach(function (c) {
        if (!c.classList.contains('np-node--core')) c.remove();
      });
    }
    if (this.corePortsEl) {
      while (this.corePortsEl.firstChild) this.corePortsEl.removeChild(this.corePortsEl.firstChild);
    }
    this.corePorts = [];
    this.items.forEach(function (label) {
      self._addNode(label, false);
    });
    this._sync();
    this._relayout();
  };

  /* Compatibilidad */
  NodePicker.prototype.attachDragHandlers = function () {
    return this;
  };

  /* Limpieza */
  NodePicker.prototype.destroy = function () {
    window.removeEventListener('mousemove', this._boundMove);
    window.removeEventListener('mouseup', this._boundUp);
    if (this._ro) {
      this._ro.disconnect();
      this._ro = null;
    }
    this.nodes = [];
  };

  CYBER.NodePicker = NodePicker;

})(window.CYBER = window.CYBER || {});
