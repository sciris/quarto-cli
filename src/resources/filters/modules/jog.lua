--- jog.lua – walk the pandoc AST with context, and with inplace modification.
---
--- Copyright: © 2024 Albert Krewinkel, Carlos Scheidegger
--- License: MIT – see LICENSE for details

local pandoc = require 'pandoc'
local List   = require 'pandoc.List'

local debug_getmetatable = debug.getmetatable

--- Get the element type; like pandoc.utils.type, but faster.
local function ptype (x)
  local mt = debug_getmetatable(x)
  if mt then
    local name = mt.__name
    return name or type(x)
  else
    return type(x)
  end
end

--- Checks whether the object is a list type.
local listy_type = {
  Blocks = true,
  Inlines = true,
  List = true,
}

local function run_filter_function (fn, element, context)
  if fn == nil then
    return element
  end

  local result, continue = fn(element, context)
  if result == nil then
    return element, continue
  else
    return result, continue
  end
end

--- Set of Block and Inline tags that are leaf nodes.
local leaf_node_tags = {
  Code = true,
  CodeBlock = true,
  HorizontalRule = true,
  LineBreak = true,
  Math = true,
  RawBlock = true,
  RawInline = true,
  Space = true,
  SoftBreak = true,
  Str = true,
}

--- The leaf tags above that are inlines (the rest are blocks).
local inline_leaf_tags = {
  Code = true,
  LineBreak = true,
  Math = true,
  RawInline = true,
  Space = true,
  SoftBreak = true,
  Str = true,
}

--- Set of Block and Inline tags that have nested items in `.contents` only.
local content_only_node_tags = {
  -- Blocks with Blocks content
  BlockQuote = true,
  Div = true,
  Header = true,
  -- Blocks with Inlines content
  Para = true,
  Plain = true,
  -- Blocks with List content
  LineBlock = true,
  BulletList = true,
  OrderedList = true,
  DefinitionList = true,
  -- Inlines with Inlines content
  Cite = true,
  Emph = true,
  Link = true,
  Quoted = true,
  SmallCaps = true,
  Span = true,
  Strikeout = true,
  Strong = true,
  Subscript = true,
  Superscript = true,
  Underline = true,
  -- Inline with Blocks content
  Note = true,
}

--- Blocks whose only children are inlines.
local inline_content_block_tags = {
  Para = true,
  Plain = true,
  Header = true,
  LineBlock = true,
}

--- Filter keys that need a traversal to visit inlines.
local inline_filter_keys = {
  Inline = true, Inlines = true,
  Cite = true, Code = true, Emph = true, Image = true, LineBreak = true,
  Link = true, Math = true, Note = true, Quoted = true, RawInline = true,
  SmallCaps = true, SoftBreak = true, Space = true, Span = true, Str = true,
  Strikeout = true, Strong = true, Subscript = true, Superscript = true,
  Underline = true,
}

--- Whether a traversal with this filter can skip the inline children of
--- blocks. Inlines can only hold blocks inside notes, so this is safe when
--- the filter handles no inlines and the document has no notes. The filter
--- chain checks for notes up front (runemulation.lua); until then, don't skip.
local function can_skip_inlines (filter)
  local flags = rawget(_G, 'flags')
  if type(flags) ~= 'table' or not flags.notes_known or flags.has_notes then
    return false
  end
  for key in pairs(filter) do
    if inline_filter_keys[key] then
      return false
    end
  end
  return true
end

--- Apply the filter on the nodes below the given element.
local function recurse (element, tp, jogger, skip_inlines, skippable)
  tp = tp or ptype(element)
  local tag = element.tag
  if leaf_node_tags[tag] or (skip_inlines and inline_content_block_tags[tag]) then
    -- do nothing, cannot traverse any deeper
  elseif tp == 'table' then
    for key, value in pairs(element) do
      element[key] = jogger(value)
    end
  elseif content_only_node_tags[tag] or
         tp == 'Cell' or tp == 'pandoc Cell' then
    element.content = jogger(element.content)
  elseif tag == 'Image' then
    element.caption = jogger(element.caption)
  elseif tag == 'Table' then
    element.caption = jogger(element.caption)
    element.head    = jogger(element.head)
    element.bodies  = jogger(element.bodies)
    element.foot    = jogger(element.foot)
  elseif tag == 'Caption' then
    element.long = jogger(element.long)
    element.short = element.short and jogger(element.short)
  elseif tag == 'Figure' then
    element.caption = jogger(element.caption)
    element.content = jogger(element.content)
  elseif tp == 'Meta' then
    for key, value in pairs(element) do
      element[key] = jogger(value)
    end
  elseif tp == 'Row' or tp == 'pandoc Row' then
    element.cells    = jogger(element.cells)
  elseif tp == 'pandoc TableHead' or tp == 'pandoc TableFoot' or
         tp == 'TableHead' or tp == 'TableFoot' then
    element.rows    = jogger(element.rows)
  elseif tp == 'pandoc TableBody' or tp == 'TableBody' then
    element.head    = jogger(element.head)
    element.body    = jogger(element.body)
  elseif tp == 'Blocks' or tp == 'Inlines' then
    local expected_itemtype = tp == 'Inlines' and 'Inline' or 'Block'
    -- Items are mostly leaves (Str, Space, ...) that the filter doesn't
    -- handle: pass over those without a call, and only rebuild the list
    -- once some item comes back changed.
    local out = nil
    local i = 1
    local item = element[1]
    while item ~= nil do
      local result
      local mt = skippable and debug_getmetatable(item)
      if mt and mt.__name == expected_itemtype and skippable[item.tag] then
        result = item
      else
        result = jogger(item)
      end
      if out == nil and not rawequal(result, item) then
        out = {}
        for j = 1, i - 1 do
          out[j] = element[j]
        end
      end
      if out ~= nil then
        local resulttype = ptype(result)
        if resulttype ~= tp and resulttype ~= expected_itemtype then
          -- neither the list type nor the list's item type. Try to convert.
          result = pandoc[tp](result)
          resulttype = tp
        end
        if resulttype == tp then
          for _, sublistitem in ipairs(result) do
            out[#out + 1] = sublistitem
          end
        else
          out[#out + 1] = result
        end
      end
      i = i + 1
      item = element[i]
    end
    if out ~= nil then
      local n = #out
      for j = 1, n do
        element[j] = out[j]
      end
      -- unset remaining indices if the new list is shorter than the old
      local pos = n + 1
      while element[pos] ~= nil do
        element[pos] = nil
        pos = pos + 1
      end
    end
  elseif tp == 'List' then
    local i, item = 1, element[1]
    while item do
      element[i] = jogger(item)
      i, item = i+1, element[i+1]
    end
  elseif tp == 'Caption' then
    element.long = jogger(element.long)
    element.short = element.short and jogger(element.short)
  elseif tp == 'Pandoc' then
    element.meta = jogger(element.meta)
    element.blocks = jogger(element.blocks)
  else
    error("Don't know how to traverse " .. (element.t or tp))
  end
  return element
end

local non_joggable_types = {
  ['Attr'] = true,
  ['boolean'] = true,
  ['nil'] = true,
  ['number'] = true,
  ['string'] = true,
}

local function get_filter_function(element, filter, tp)
  if non_joggable_types[tp] or tp == 'table' then
    return nil
  elseif tp == 'Block' then
    return filter[element.tag] or filter.Block
  elseif tp == 'Inline' then
    return filter[element.tag] or filter.Inline
  else
    return filter[tp]
  end
end

local function make_jogger (filter, context)
  local is_topdown = filter.traverse == 'topdown'
  local skip_inlines = can_skip_inlines(filter)
  -- Leaf tags this filter has no function for; list traversal passes over
  -- these items directly. (Context isn't needed: no function runs on them.)
  local skippable = {}
  for tag in pairs(leaf_node_tags) do
    local generic = inline_leaf_tags[tag] and filter.Inline or filter.Block
    if filter[tag] == nil and generic == nil then
      skippable[tag] = true
    end
  end
  local jogger

  jogger = function (element)
    if context then
      context:insert(element)
    end
    local tp = ptype(element)
    local result, continue = nil, true
    if non_joggable_types[tp] then
      result = element
    elseif tp == 'table' then
      result = recurse(element, tp, jogger, skip_inlines, skippable)
    else
      local fn = get_filter_function(element, filter, tp)
      if is_topdown then
        result, continue = run_filter_function(fn, element, context)
        if continue ~= false then
          -- recurse on the original element, but discard the result.
          recurse(element, tp, jogger, skip_inlines, skippable)
        end
        return result
      else
        element = recurse(element, tp, jogger, skip_inlines, skippable)
        result = run_filter_function(fn, element, context)
      end
    end

    if context then
      context:remove() -- remove this element from the context
    end
    return result
  end
  return jogger
end

local element_name_map = {
  Cell = 'pandoc Cell',
  Row = 'pandoc Row',
  TableHead = 'pandoc TableHead',
  TableFoot = 'pandoc TableFoot',
}

--- Function to traverse the pandoc AST with context.
local function jog(element, filter)
  local context = filter.context and List{} or nil

  -- Table elements have a `pandoc ` prefix in the name
  for from, to in pairs(element_name_map) do
    filter[to] = filter[from]
  end

  -- Check if we can just call Pandoc and Meta and be done
  if ptype(element) == 'Pandoc' then
    local must_recurse = false
    for name in pairs(filter) do
      if string.match(name, '^[A-Z]') and
         name ~= 'Pandoc' and name ~= 'Meta' then
        must_recurse = true
        break
      end
    end
    if not must_recurse then
      element.meta = run_filter_function(filter.Meta, element.meta, context)
      element = run_filter_function(filter.Pandoc, element, context)
      return element
    end
  end

  -- Create and call traversal function
  local jog_internal = make_jogger(filter, context)
  return jog_internal(element)
end

--- Add `jog` as a method to all pandoc AST elements
-- This uses undocumented features and might break!
local function add_method(funname)
  funname = funname or 'jog'
  pandoc.Space()          -- init metatable 'Inline'
  pandoc.HorizontalRule() -- init metatable 'Block'
  pandoc.Meta{}           -- init metatable 'Meta'
  pandoc.Pandoc{}         -- init metatable 'Pandoc'
  pandoc.Blocks{}         -- init metatable 'Blocks'
  pandoc.Inlines{}        -- init metatable 'Inlines'
  pandoc.Caption{}        -- init metatable 'Caption'
  pandoc.Cell{}           -- init metatable 'Cell'
  pandoc.Row{}            -- init metatable 'Row'
  pandoc.TableHead{}      -- init metatable 'TableHead'
  pandoc.TableFoot{}      -- init metatable 'TableFoot'
  local reg = debug.getregistry()
  List{
    'Block', 'Inline', 'Pandoc',
    'pandoc Cell', 'pandoc Row', 'pandoc TableHead', 'pandoc TableFoot',
    'Caption', 'Cell', 'Row', 'TableHead', 'TableFoot',
  }:map(
    function (name)
      if reg[name] then
        reg[name].methods[funname] = jog
      end
    end
  )
  for name in pairs(listy_type) do
    if reg[name] then
      reg[name][funname] = jog
    end
  end
  if reg['Meta'] then
    reg['Meta'][funname] = jog
  end
end

local mt = {
  __call = function (_, ...)
    return jog(...)
  end
}

local M = setmetatable({}, mt)
M.jog = jog
M.add_method = add_method

return M
