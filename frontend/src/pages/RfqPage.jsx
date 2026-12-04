import React, { useState, useEffect, useRef } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import {
  FileText,
  Plus,
  Send,
  CheckCircle,
  Clock,
  Building,
  DollarSign,
  Truck,
  ArrowRight,
  ShieldCheck,
  ChevronRight,
  Trash2,
  Calendar,
  Check,
  Search,
  RefreshCw,
  Inbox,
  MessageSquare,
  Users,
  Tag,
  Layers
} from 'lucide-react';
import { toast } from 'react-toastify';
import apiClient from '../api/client';
import { geoApi } from '../api/geo';
import { deliveryApi } from '../api/delivery';
import { RecurringCycleControls } from '../components/procurement/RecurringCycleControls';

export const RfqPage = () => {
  const { user, token } = useAuth();
  const navigate=useNavigate();
  const [awardAddress,setAwardAddress]=useState(''),[awardConsent,setAwardConsent]=useState(false);
  const awardIntents=useRef(new Map());
  const [activeTab, setActiveTab] = useState(user?.role === 'SUPPLIER' ? 'supplier' : 'buyer');
  const [buyerTab, setBuyerTab] = useState('requests');
  const buyerPanelRef = useRef(null);
  const [supplierTab, setSupplierTab] = useState('open');
  const [openReqSearch, setOpenReqSearch] = useState('');
  const [openReqFilter, setOpenReqFilter] = useState('ALL');
  const location = useLocation();
  useEffect(() => {
    const id = location.hash.slice(1);
    if (user?.role !== 'SUPPLIER' || !['supplier-invitations', 'supplier-collective', 'supplier-counteroffers'].includes(id)) return;
    if (id === 'supplier-collective' || id === 'supplier-counteroffers') setSupplierTab('negotiations');
    else if (id === 'supplier-invitations') setSupplierTab('open');
    const frame = requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }));
    return () => cancelAnimationFrame(frame);
  }, [location.hash, user?.role, activeTab]);

  // B6: Buyer-first multi-item shopping list, stored in the existing RFQ page.
  const emptyItem = () => ({ family_id: '', quantity: '', unit: 'kg', requirements: '', target_price_pkr: '' });
  const encodeItemTargetNotes = (items, families) => {
    const entries = items
      .map((item, idx) => {
        if (!item.target_price_pkr) return null;
        const fam = families.find((f) => String(f.id) === String(item.family_id));
        const label = fam?.name || `Product ${idx + 1}`;
        return `#${idx + 1} ${label}: PKR ${item.target_price_pkr}/${item.unit}`;
      })
      .filter(Boolean);
    return entries.length > 0 ? `Target Prices: ${entries.join(' | ')}` : '';
  };
  const parseItemTargetNotes = (notes, items, requestTargetPrice) => {
    const byLine = {};
    if (typeof notes === 'string' && notes.includes('Target Prices:')) {
      const regex = /#(\d+)\s+[^:]+:\s*PKR\s*([0-9]+(?:\.[0-9]{1,2})?)/gi;
      let match;
      while ((match = regex.exec(notes)) !== null) {
        byLine[Number(match[1])] = match[2];
      }
    }
    return (items || []).map((item, idx) => {
      const lineNum = item.line_number || idx + 1;
      if (item.target_price_pkr != null && item.target_price_pkr !== '') {
        return String(item.target_price_pkr);
      }
      if (byLine[lineNum]) return byLine[lineNum];
      if ((items || []).length === 1 && requestTargetPrice != null && requestTargetPrice !== '') {
        return String(requestTargetPrice);
      }
      return '';
    });
  };
  const [shoppingList, setShoppingList] = useState([emptyItem()]);
  const [deliveryArea, setDeliveryArea] = useState('');
  const [quoteDeadline, setQuoteDeadline] = useState('');
  const [targetPricePkr, setTargetPricePkr] = useState('');
  const [requiredDeliveryDate, setRequiredDeliveryDate] = useState('');
  const [openToSuppliers, setOpenToSuppliers] = useState(true);
  const [openBuyerRequests, setOpenBuyerRequests] = useState([]);
  const [archivedRequests, setArchivedRequests] = useState([]);
  const [requestViewTab, setRequestViewTab] = useState('active');
  const [openRequestsMeta, setOpenRequestsMeta] = useState({ eligible_supplier: true, active_listings_count: 0, reason: null });
  const [openRequestsLoading, setOpenRequestsLoading] = useState(false);
  const [openRequestsError, setOpenRequestsError] = useState('');
  const [buyerMode,setBuyerMode] = useState('SINGLE_BUYER');
  const [purchaseCadence,setPurchaseCadence] = useState('ONE_TIME');
  const [joinDeadline,setJoinDeadline] = useState('');
  const [minimumBuyers,setMinimumBuyers] = useState(2);
  const [collectiveGroup,setCollectiveGroup] = useState(null);
  const [myCollectiveInvites,setMyCollectiveInvites] = useState([]);
  const [inviteBuyerId,setInviteBuyerId] = useState('');
  const [joinQuantities,setJoinQuantities] = useState({});
  const [recurringContracts,setRecurringContracts] = useState([]);
  const [recurringCadenceDay,setRecurringCadenceDay] = useState(1);
  const [recurringTime,setRecurringTime] = useState('09:00');
  const [recurringStart,setRecurringStart] = useState('');
  const [recurringEnd,setRecurringEnd] = useState('');
  const [recurringUpcoming,setRecurringUpcoming] = useState(null);
  const [reviewedAwardLines,setReviewedAwardLines] = useState({});
  const [awardPreview,setAwardPreview] = useState(null);
  const [collectiveSupplierId,setCollectiveSupplierId]=useState('');
  const [collectiveBids,setCollectiveBids]=useState([]);
  const [collectiveBidGroupId,setCollectiveBidGroupId]=useState(null);
  const [collectiveApprovalPreview,setCollectiveApprovalPreview]=useState(null);
  const [replaceCollectiveConsent,setReplaceCollectiveConsent]=useState(false);
  const [collectiveSupplierInbox,setCollectiveSupplierInbox]=useState([]);
  const [collectiveSupplierListings,setCollectiveSupplierListings]=useState([]);
  const [collectiveSellerDrafts,setCollectiveSellerDrafts]=useState({});
  const [recurringCycles,setRecurringCycles]=useState([]);
  const [recurringCyclesContract,setRecurringCyclesContract]=useState(null);

  const [familyChoices, setFamilyChoices] = useState([]);
  const [savedRequests, setSavedRequests] = useState([]);
  const [legacyRequests, setLegacyRequests] = useState([]);
  const [convertingLegacy, setConvertingLegacy] = useState(null);
  const [activeRequest, setActiveRequest] = useState(null);
  const [shoppingBusy, setShoppingBusy] = useState(false);
  const [shoppingError, setShoppingError] = useState('');
  const [selectedMatchRequest, setSelectedMatchRequest] = useState(null);
  const [supplierMatches, setSupplierMatches] = useState([]);
  const [supplierInvitations, setSupplierInvitations] = useState([]);
  const [supplierInbox, setSupplierInbox] = useState([]);
  const [matchingBusy, setMatchingBusy] = useState(false);
  const [selectedQuotesRequest,setSelectedQuotesRequest] = useState(null);
  const [buyerQuotes,setBuyerQuotes] = useState([]);
  const [supplierQuoteDrafts,setSupplierQuoteDrafts] = useState({});
  const [quoteBusy,setQuoteBusy] = useState(false);
  const [mySmartQuotes,setMySmartQuotes] = useState([]);
  const [quoteHistory,setQuoteHistory] = useState(null);
  const [quoteComparison,setQuoteComparison]=useState(null);
  const [compareRequestId,setCompareRequestId]=useState(null);
  const [counterofferDrafts,setCounterofferDrafts]=useState({});
  const [buyerCounteroffers,setBuyerCounteroffers]=useState([]);
  const [supplierCounteroffers,setSupplierCounteroffers]=useState([]);
  const [supplierCounterDrafts,setSupplierCounterDrafts]=useState({});
  const [deliveryClusters,setDeliveryClusters]=useState([]);
  const [deliveryClusterId,setDeliveryClusterId]=useState(user?.base_cluster_id?String(user.base_cluster_id):'');
  const [deliveryOptionResults,setDeliveryOptionResults]=useState({});
  const [deliveryAddresses,setDeliveryAddresses]=useState([]);
  const [chosenAddress,setChosenAddress]=useState('');
  const [deliveryChoices,setDeliveryChoices]=useState({});
  const deliveryAccountRef=useRef(user?.id);
  deliveryAccountRef.current=user?.id;



  const availableUnits = familyId => {
    const family = familyChoices.find(choice => String(choice.id) === String(familyId));
    if (!family) return ['kg','g','l','ml','bag','tin','carton','sack','pack'];
    const listed = [...(family.allowed_pack_units || []), ...(family.allowed_purchasing_units || [])]
      .filter(x => typeof x === 'string').map(x => x.toLowerCase().trim());
    return [...new Set(listed)].filter(x => ['kg','g','l','ml','bag','tin','carton','sack','pack'].includes(x));
  };
  const newRequestKey = () => `buyer-${crypto.randomUUID()}`;
  const toLocalInput = value => {
    if (!value) return '';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 16);
  };

  useEffect(() => {
    if (!token || user?.role !== 'BUYER') return;
    let alive = true;
    const refresh = async () => {
      try {
        const [catalogRes, requestRes, archivedRes] = await Promise.all([
          apiClient.get('/catalog/families'),
          apiClient.get('/procurement/requests'),
          apiClient.get('/procurement/requests', { params: { archived: true } }).catch(() => ({ data: {} }))
        ]);
        const catalog = catalogRes?.data || {};
        const requests = requestRes?.data || {};
        const archived = archivedRes?.data || {};
        if (alive) {
          setShoppingError('');
          setFamilyChoices((catalog.data?.families || []).filter(x => x.is_active && x.approval_status === 'APPROVED'));
          setSavedRequests(requests.data?.requests || []);
          setArchivedRequests(archived.data?.requests || []);
          setLegacyRequests((requests.data?.legacy_requests || []).filter(x => !x.already_converted));
        }
      } catch (error) {
        if (alive) {
          setShoppingError(
            error?.response?.data?.error?.message ||
            error?.message ||
            'Shopping list could not be loaded'
          );
        }
      }
    };
    refresh();
    return () => { alive = false; };
  }, [token, user?.role]);

  const refreshRequests = async () => {
    const [activeRes, archRes] = await Promise.all([
      fetch('/api/v1/procurement/requests', { headers: { Authorization: `Bearer ${token}` } }),
      fetch('/api/v1/procurement/requests?archived=true', { headers: { Authorization: `Bearer ${token}` } }),
    ]);
    const body = await activeRes.json();
    const archBody = await archRes.json().catch(() => ({}));
    if (!activeRes.ok) throw Error(body.error?.message || 'Could not refresh requests');
    setSavedRequests(body.data?.requests || []);
    setArchivedRequests(archBody.data?.requests || []);
    setLegacyRequests((body.data?.legacy_requests || []).filter(x => !x.already_converted));
  };

  const reviewLegacyRequest = legacy => {
    setActiveRequest(null);
    setConvertingLegacy(legacy);
    setShoppingError('');
    if (legacy.cluster_name && !deliveryArea) setDeliveryArea(`${legacy.cluster_name}, Lahore`);
    else if (!deliveryArea) setDeliveryArea('Lahore');
    if (legacy.needed_by_date) setQuoteDeadline(toLocalInput(legacy.needed_by_date));
    else if (!quoteDeadline) setQuoteDeadline(toLocalInput(new Date(Date.now() + 5 * 86400000)));
    setShoppingList([{
      family_id: legacy.family_id ? String(legacy.family_id) : '',
      quantity: legacy.target_quantity ? String(legacy.target_quantity) : '1',
      unit: (legacy.target_unit || 'kg').toLowerCase(),
      requirements: legacy.desired_specs || legacy.commodity_name || ''
    }]);
  };

  const convertLegacyToDraft = async () => {
    if (!convertingLegacy) return;
    setShoppingBusy(true);
    setShoppingError('');
    try {
      const item = shoppingList[0] || {};
      const quoteDate = quoteDeadline ? new Date(quoteDeadline).toISOString() : null;
      const joinDate = buyerMode === 'COLLECTIVE' && joinDeadline
        ? new Date(joinDeadline).toISOString()
        : null;
      const res = await fetch(`/api/v1/procurement/legacy-requests/${convertingLegacy.id}/convert`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-Idempotency-Key': `legacy-convert-${convertingLegacy.id}-${crypto.randomUUID()}`
        },
        body: JSON.stringify({
          confirm_conversion: true,
          ownership: buyerMode,
          frequency: purchaseCadence,
          delivery_area: deliveryArea,
          quote_deadline: quoteDate,
          ...(joinDate ? { join_deadline: joinDate } : {}),
          family_id: item.family_id ? Number(item.family_id) : null,
          quantity: item.quantity,
          unit: item.unit,
          requirements: item.requirements,
          notes: convertingLegacy.notes || undefined
        })
      });
      const body = await res.json();
      if (!res.ok) throw Error(body.error?.message || 'Could not convert legacy request');
      setConvertingLegacy(null);
      await refreshRequests();
      toast.success(`Converted ${convertingLegacy.request_code} to Smart Hub draft ${body.data?.request?.request_code || ''}`);
    } catch (err) {
      setShoppingError(err.message);
    } finally {
      setShoppingBusy(false);
    }
  };

  const loadShoppingDraft = async requestId => {
    setShoppingBusy(true);
    setShoppingError('');
    try {
      const response = await fetch(`/api/v1/procurement/requests/${requestId}`, {
        headers: {Authorization: `Bearer ${token}`}
      });
      const body = await response.json();
      if (!response.ok) throw Error(body.error?.message || 'Could not open request');
      const request = body.data.request;
      if (request.status !== 'DRAFT') throw Error('Published requests cannot be edited');
      setActiveRequest(request);
      const parsedTargets = parseItemTargetNotes(request.notes, request.items, request.target_price_pkr);
      setShoppingList(request.items.map((item, idx) => ({
        family_id: String(item.family_id),
        quantity: String(item.quantity),
        unit: item.unit,
        requirements: item.requirements || '',
        target_price_pkr: parsedTargets[idx] || ''
      })));
      setTargetPricePkr(request.target_price_pkr ? String(request.target_price_pkr) : '');
      setRequiredDeliveryDate(request.required_delivery_date ? String(request.required_delivery_date).slice(0, 10) : '');
      setDeliveryArea(request.delivery_area || '');
      setQuoteDeadline(toLocalInput(request.quote_deadline));
      setBuyerMode(request.ownership||'SINGLE_BUYER');
      setPurchaseCadence(request.frequency||'ONE_TIME');
      setJoinDeadline(toLocalInput(request.join_deadline));
      setBuyerTab('create');
    } catch (error) {
      setShoppingError(error.message);
      toast.error(error.message);
    } finally { setShoppingBusy(false); }
  };

  const submitShoppingList = async publish => {
    if (!token) return;
    setShoppingError('');
    setShoppingBusy(true);
    try {
      if (publish && (buyerMode!=='SINGLE_BUYER'||purchaseCadence!=='ONE_TIME'))
        throw Error('Group and recurring requests use their dedicated consent setup, not one-time publishing.');
      if (publish && !quoteDeadline) throw Error('Please choose a quotation closing time.');
      const itemTargetNotes = encodeItemTargetNotes(shoppingList, familyChoices);
      const itemsWithTargets = shoppingList.filter((item) => item.target_price_pkr && String(item.target_price_pkr).trim() !== '');
      const singleItemTarget = shoppingList.length === 1 && itemsWithTargets.length === 1
        ? String(itemsWithTargets[0].target_price_pkr).trim()
        : null;
      const payload = {
        ownership: buyerMode, frequency: purchaseCadence,
        award_policy: 'SPLIT_ALLOWED', priority: 'BEST_VALUE',
        delivery_area: deliveryArea,
        open_to_suppliers: openToSuppliers,
        ...(singleItemTarget ? { target_price_pkr: singleItemTarget } : {}),
        ...(itemTargetNotes ? { notes: itemTargetNotes } : {}),
        ...(requiredDeliveryDate ? { required_delivery_date: requiredDeliveryDate } : {}),
        quote_deadline: quoteDeadline ? new Date(quoteDeadline).toISOString() : null,
        join_deadline: buyerMode==='COLLECTIVE' && joinDeadline
          ? new Date(joinDeadline).toISOString() : null,
        items: shoppingList.map(item => ({
          family_id: Number(item.family_id),
          quantity: item.quantity,
          unit: item.unit,
          requirements: item.requirements,
          ...(item.target_price_pkr ? { target_price_pkr: item.target_price_pkr } : {}),
          allow_substitutions: false
        }))
      };
      const editing = Boolean(activeRequest);
      const url = editing
        ? `/api/v1/procurement/requests/${activeRequest.id}`
        : '/api/v1/procurement/requests';
      const response = await fetch(url, {
        method: editing ? 'PATCH' : 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-Idempotency-Key': newRequestKey()
        },
        body: JSON.stringify(editing ? {...payload, version_number: activeRequest.version_number} : payload)
      });
      const body = await response.json();
      if (!response.ok) throw Error(body.error?.message || 'Could not save shopping list');
      let saved = body.data.request;
      if (publish) {
        const published = await fetch(`/api/v1/procurement/requests/${saved.id}/publish`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'X-Idempotency-Key': newRequestKey()
          },
          body: JSON.stringify({version_number: saved.version_number})
        });
        const result = await published.json();
        if (!published.ok) {
          setActiveRequest(saved);
          throw Error(result.error?.message || 'Saved as draft; publication failed');
        }
        saved = result.data.request;
      }
      setActiveRequest(publish ? null : saved);
      if (publish) {
        setShoppingList([emptyItem()]);
        setDeliveryArea('');
        setQuoteDeadline('');
        setTargetPricePkr('');
        setRequiredDeliveryDate('');
      }
      await refreshRequests();
      if (publish) setBuyerTab('requests');
      toast.success(publish ? 'Shopping list published. Eligible suppliers can now discover and quote.' : 'Shopping list draft saved');
    } catch (error) {
      setShoppingError(error.message);
      toast.error(error.message);
    } finally { setShoppingBusy(false); }
  };

  const closeShoppingRequest = async (request) => {
    try {
      setShoppingBusy(true);
      const response = await fetch(`/api/v1/procurement/requests/${request.id}/close`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error?.message || 'Could not close request');
      await refreshRequests();
      toast.success('Request closed');
    } catch (error) {
      toast.error(error.message);
    } finally {
      setShoppingBusy(false);
    }
  };

  const archiveShoppingRequest = async (request) => {
    try {
      setShoppingBusy(true);
      const response = await fetch(`/api/v1/procurement/requests/${request.id}/archive`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error?.message || 'Could not archive request');
      await refreshRequests();
      toast.success('Request moved to Archived');
    } catch (error) {
      toast.error(error.message);
    } finally {
      setShoppingBusy(false);
    }
  };

  const restoreShoppingRequest = async (request) => {
    try {
      setShoppingBusy(true);
      const response = await fetch(`/api/v1/procurement/requests/${request.id}/restore`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error?.message || 'Could not restore request');
      await refreshRequests();
      toast.success('Request restored');
    } catch (error) {
      toast.error(error.message);
    } finally {
      setShoppingBusy(false);
    }
  };

  const deleteShoppingRequest = async (request) => {
    try {
      setShoppingBusy(true);
      setShoppingError('');
      const response = await fetch(`/api/v1/procurement/requests/${request.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error?.message || 'Could not delete request');
      setSavedRequests((prev) => prev.filter((item) => item.id !== request.id));
      if (activeRequest?.id === request.id) {
        setActiveRequest(null);
        setShoppingList([emptyItem()]);
        setDeliveryArea('');
        setQuoteDeadline('');
      }
      toast.success('Request deleted');
    } catch (error) {
      setShoppingError(error.message);
      toast.error(error.message);
      toast.error(error.message);
    } finally {
      setShoppingBusy(false);
    }
  };

  // B6-D invitation workflow: no buyer contact/address is returned to suppliers.
  const procurementApi = async (url, options = {}) => {
    try {
      const cleanUrl = url.startsWith('/api/v1') ? url.slice(7) : url;
      const method = (options.method || 'GET').toLowerCase();
      let data;
      if (options.body !== undefined) {
        data = typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
      }
      const res = await apiClient.request({
        url: cleanUrl,
        method,
        data,
        headers: options.headers
      });
      return res.data?.data || {};
    } catch (err) {
      throw Error(err.response?.data?.error?.message || err.message || 'Supplier request failed');
    }
  };

  const viewSupplierMatches = async requestId => {
    setMatchingBusy(true);
    setShoppingError('');
    try {
      const [matches, invitations] = await Promise.all([
        procurementApi(`/api/v1/procurement/requests/${requestId}/matches`),
        procurementApi(`/api/v1/procurement/requests/${requestId}/invitations`)
      ]);
      setCompareRequestId(null);
      setQuoteComparison(null);
      setSelectedQuotesRequest(null);
      setSelectedMatchRequest(requestId);
      setSupplierMatches(matches.matches || []);
      setSupplierInvitations(invitations.invitations || []);
      setBuyerTab('requests');
      requestAnimationFrame(() => buyerPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    } catch(err) {setShoppingError(err.message);}
    finally {setMatchingBusy(false);}
  };

  const inviteSupplier = async supplierId => {
    if (!selectedMatchRequest) return;
    setMatchingBusy(true);
    setShoppingError('');
    try {
      await procurementApi(`/api/v1/procurement/requests/${selectedMatchRequest}/invitations`, {
        method:'POST',body:JSON.stringify({supplier_id:supplierId})
      });
      const result = await procurementApi(`/api/v1/procurement/requests/${selectedMatchRequest}/invitations`);
      setSupplierInvitations(result.invitations || []);
      toast.success('Invitation sent to eligible supplier');
    } catch(err){setShoppingError(err.message);}
    finally{setMatchingBusy(false);}
  };

  const refreshSupplierInbox = async () => {
    if(!token || user?.role!=='SUPPLIER')return;
    try{
      const result=await procurementApi('/api/v1/procurement/supplier/invitations');
      setSupplierInbox(result.invitations || []);
    }catch(err){toast.error(err.message);}
  };

  useEffect(()=>{
    if(token && user?.role==='SUPPLIER')refreshSupplierInbox();
  },[token,user?.role]);

  const respondInvitation = async (invitationId, decision) => {
    setMatchingBusy(true);
    try{
      await procurementApi(`/api/v1/procurement/supplier/invitations/${invitationId}/respond`,{
        method:'POST',body:JSON.stringify({decision})
      });
      await refreshSupplierInbox();
      toast.success(decision==='INTERESTED'?'Interest registered':'Invitation declined');
    }catch(err){toast.error(err.message);}
    finally{setMatchingBusy(false);}
  };

  const refreshMySmartQuotes = async () => {
    if (!token || user?.role!=='SUPPLIER') return;
    const response=await procurementApi('/api/v1/procurement/supplier/quotes');
    setMySmartQuotes(response.quotes||[]);
  };

  const withdrawSmartQuote = async quoteId => {
    setQuoteBusy(true);
    try{
      await procurementApi(`/api/v1/procurement/supplier/quotes/${quoteId}/withdraw`,{
        method:'POST',headers:{'X-Idempotency-Key':newRequestKey()},
        body:JSON.stringify({})
      });
      await refreshMySmartQuotes();
      await refreshSupplierCounteroffers();
      toast.success('Quotation withdrawn; historical versions retained');
    }catch(error){toast.error(error.message);}
    finally{setQuoteBusy(false);}
  };

  const viewQuoteHistory = async (requestId,quoteId) => {
    setQuoteBusy(true);
    try{
      const data=await procurementApi(`/api/v1/procurement/requests/${requestId}/quotes/${quoteId}/versions`);
      setQuoteHistory(data);
    }catch(error){setShoppingError(error.message);}
    finally{setQuoteBusy(false);}
  };

  const viewBuyerQuotes = async requestId => {
    setQuoteBusy(true);
    setShoppingError('');
    try {
      const data=await procurementApi(`/api/v1/procurement/requests/${requestId}/quotes`);
      setCompareRequestId(null);
      setQuoteComparison(null);
      setSelectedMatchRequest(null);
      setSelectedQuotesRequest(requestId);
      setBuyerQuotes(data.quotes || []);
      setBuyerTab('requests');
      requestAnimationFrame(() => buyerPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    }catch(error){setShoppingError(error.message);}
    finally{setQuoteBusy(false);}
  };

  // B6-G/H: explicit physical SKU consent and server-side read-only preview.
  const previewSmartAward = async option => {
    if(!compareRequestId)return;
    setQuoteBusy(true);setShoppingError('');
    try{
      const selections=(option.lines||[]).map(line=>{
        const version=buyerQuotes.find(q=>Number(q.id)===Number(line.quote_id))?.current_version;
        const snapshot=line.supplier_sku_snapshot||{};
        const key=`${line.quote_id}:${line.request_item_id}:${version}`;
        if(!reviewedAwardLines[key])throw Error('Review and accept every selected physical SKU and packaging first.');
        return {
          request_item_id:Number(line.request_item_id),quote_id:Number(line.quote_id),
          version_number:Number(version),supplier_sku_id:Number(snapshot.supplier_sku_id),
          product_spec_id:Number(snapshot.product_spec_id),
          physical_specifications_accepted:true,
          ...(buyerQuotes.find(quote=>Number(quote.id)===Number(line.quote_id))?.quote_snapshot?.delivery_terms
            ?{delivery_terms_hash:buyerQuotes.find(quote=>Number(quote.id)===Number(line.quote_id)).quote_snapshot.delivery_terms.hash}:{})
        };
      });
      const data=await procurementApi(`/api/v1/procurement/requests/${compareRequestId}/checkout-preview`,{
        method:'POST',body:JSON.stringify({selections})
      });
      setAwardPreview({...data.preview,confirmed_selections:selections,request_id:compareRequestId});setAwardConsent(false);
      toast.success('Fee-inclusive nonbinding preview created. Real checkout remains gated.');
    }catch(e){setShoppingError(e.message);}
    finally{setQuoteBusy(false);}
  };

  // B6-F — read-only server-ranked quote combinations, not an acceptance.
  const viewSmartComparison = async requestId => {
    setQuoteBusy(true);
    setShoppingError('');
    try{
      const [compared,currentQuotes,productOffers]=await Promise.all([
        procurementApi(`/api/v1/procurement/requests/${requestId}/compare`),
        procurementApi(`/api/v1/procurement/requests/${requestId}/quotes`),
        procurementApi(`/api/v1/procurement/requests/${requestId}/counteroffers`)
      ]);
      setSelectedQuotesRequest(null);
      setSelectedMatchRequest(null);
      setCompareRequestId(requestId);
      setQuoteComparison(compared);
      setBuyerCounteroffers(productOffers.counteroffers||[]);
      setBuyerQuotes(currentQuotes.quotes||[]);
      setReviewedAwardLines({});
      setAwardPreview(null);
      setBuyerTab('requests');
      requestAnimationFrame(() => buyerPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    }catch(e){setShoppingError(e.message);}
    finally{setQuoteBusy(false);}
  };

  const submitProductCounteroffers=async quote=>{
    const fields=counterofferDrafts[quote.id]||{};
    const lines=(quote.quote_snapshot?.lines||[])
      .filter(line=>String(fields[line.request_item_id]||'').trim())
      .map(line=>({request_item_id:Number(line.request_item_id),
        proposed_unit_price:String(fields[line.request_item_id]).trim()}));
    if(!lines.length){setShoppingError('Enter a numeric offer on at least one selected product.');return;}
    setQuoteBusy(true);setShoppingError('');
    try{
      await procurementApi(`/api/v1/procurement/requests/${compareRequestId}/quotes/${quote.id}/counteroffers`,{
        method:'POST',headers:{'X-Idempotency-Key':newRequestKey()},
        body:JSON.stringify({version_number:Number(quote.current_version),lines})
      });
      const data=await procurementApi(`/api/v1/procurement/requests/${compareRequestId}/counteroffers`);
      setBuyerCounteroffers(data.counteroffers||[]);
      setCounterofferDrafts(old=>({...old,[quote.id]:{}}));
      toast.success('Product counteroffer submitted. No payment or order created.');
    }catch(error){setShoppingError(error.message);}
    finally{setQuoteBusy(false);}
  };
  useEffect(()=>{
    let active=true;
    setDeliveryAddresses([]);setChosenAddress('');setDeliveryChoices({});
    if(user?.role!=='BUYER')return;
    geoApi.getClusters().then(result=>setDeliveryClusters(result?.data?.clusters||[]))
      .catch(()=>setDeliveryClusters([]));
    deliveryApi.getBuyerAddresses().then(result=>{if(active)setDeliveryAddresses(result.data||[]);}).catch(()=>{if(active)setDeliveryAddresses([]);});
    return()=>{active=false;};
  },[user?.id,user?.role,token]);
  const chooseDelivery=async(quote,mode,pickupPointId=null)=>{
    const owner=user?.id;
    setQuoteBusy(true);setShoppingError('');
    try{
      const result=await procurementApi(`/api/v1/procurement/requests/${compareRequestId}/quotes/${quote.id}/delivery-choice`,{
        method:'POST',headers:{'X-Idempotency-Key':newRequestKey()},body:JSON.stringify({cluster_id:Number(deliveryClusterId),mode,
          ...(mode==='PICKUP'?{pickup_point_id:Number(pickupPointId)}:{address_id:Number(chosenAddress)})})});
      if(deliveryAccountRef.current!==owner)return;
      setDeliveryChoices(old=>({...old,[quote.id]:result.delivery_terms}));
      toast.success('Delivery choice recorded. Supplier must publish a revised quote before your final approval.');
    }catch(error){setShoppingError(error.message);}finally{setQuoteBusy(false);}
  };
  const loadSupplierDeliveryChoices=async invitation=>{
    const owner=user?.id;
    setQuoteBusy(true);
    try{
      const result=await procurementApi(`/api/v1/procurement/supplier/requests/${invitation.request_id}/delivery-choices`);
      if(deliveryAccountRef.current!==owner)return;
      const choices=result.choices||[];
      setDeliveryChoices(old=>({...old,['supplier:'+invitation.invitation_id]:choices}));
      if(choices.length===0){
        toast.info('No cluster delivery rates configured yet — enter delivery fee manually or configure rates in Business Profile.');
      }
    }catch(error){toast.error(error.message);}finally{setQuoteBusy(false);}
  };
  const viewSupplierDeliveryOptions=async quote=>{
    if(!deliveryClusterId){setShoppingError('Select your delivery area cluster first.');return;}
    setQuoteBusy(true);setShoppingError('');
    try{
      const data=await procurementApi(
        `/api/v1/procurement/requests/${compareRequestId}/quotes/${quote.id}/delivery-options?cluster_id=${encodeURIComponent(deliveryClusterId)}`
      );
      setDeliveryOptionResults(old=>({...old,[quote.id]:data.options}));
    }catch(error){setShoppingError(error.message);}
    finally{setQuoteBusy(false);}
  };
  const refreshSupplierCounteroffers=async()=>{
    if(!token||user?.role!=='SUPPLIER')return;
    try{
      const data=await procurementApi('/api/v1/procurement/supplier/counteroffers');
      setSupplierCounteroffers(data.counteroffers||[]);
    }catch(error){toast.error(error.message);}
  };
  const respondProductCounteroffer=async(offer,decision)=>{
    setQuoteBusy(true);setShoppingError('');
    try{
      const proposed=String(supplierCounterDrafts[offer.id]||'').trim();
      await procurementApi(`/api/v1/procurement/supplier/counteroffers/${offer.id}/respond`,{
        method:'POST',body:JSON.stringify(decision==='COUNTER_AGAIN'
          ?{decision,proposed_unit_price:proposed}:{decision})
      });
      await refreshSupplierCounteroffers();
      toast.success('Decision saved. Publish a revised supplier quotation before buyer checkout.');
    }catch(error){setShoppingError(error.message);}
    finally{setQuoteBusy(false);}
  };
  useEffect(()=>{
    if(token&&user?.role==='SUPPLIER')refreshSupplierCounteroffers();
  },[token,user?.role]);

  const updateQuoteDraft = (invitationId,patch) => {
    setSupplierQuoteDrafts(old=>({
      ...old,[invitationId]:{...(old[invitationId]||{}),...patch}
    }));
  };

  const submitSmartSupplierQuote = async invitation => {
    setQuoteBusy(true);
    try {
      const saved=supplierQuoteDrafts[invitation.invitation_id]||{};
      const lines=(invitation.items||[]).flatMap(item=>{
        const line=saved.lines?.[item.id];
        return line?.supplier_listing_id && line?.unit_price ? [{
          request_item_id:item.id,
          supplier_listing_id:Number(line.supplier_listing_id),
          quantity:String(item.quantity),
          unit_price:String(line.unit_price)
        }] : [];
      });
      if(!lines.length)throw Error('Select an eligible listing and price for at least one item.');
      const deadline=saved.valid_until || new Date(Date.now()+24*60*60*1000).toISOString();
      const result=await procurementApi(`/api/v1/procurement/supplier/requests/${invitation.request_id}/quotes`,{
        method:'POST',
        headers:{'X-Idempotency-Key':newRequestKey()},
        body:JSON.stringify({
          lines,delivery_fee:saved.delivery_fee||'0',
          delivery_lead_days:Number(saved.delivery_lead_days??2),
          valid_until:new Date(deadline).toISOString(),
          supplier_notes:saved.supplier_notes||'',
          ...(saved.delivery_quote_code?{delivery_quote_code:saved.delivery_quote_code}:{})
        })
      });
      toast.success(`Quotation version ${result.quote.version_number} submitted`);
      await refreshMySmartQuotes();
      await refreshSupplierCounteroffers();
      setSupplierQuoteDrafts(old=>({...old,[invitation.invitation_id]:{}}));
    }catch(error){toast.error(error.message);}
    finally{setQuoteBusy(false);}
  };

  useEffect(()=>{
    if(token && user?.role==='SUPPLIER'){
      refreshMySmartQuotes().catch(error=>toast.error(error.message));
      refreshSupplierCounteroffers().catch(error=>toast.error(error.message));
    }
  },[token,user?.role]);

  const refreshProcurementModes = async () => {
    if(!token||user?.role!=='BUYER')return;
    const [invites,contracts]=await Promise.all([
      procurementApi('/api/v1/procurement/collectives/my-invitations'),
      procurementApi('/api/v1/procurement/recurring')
    ]);
    setMyCollectiveInvites(invites.invitations||[]);
    setRecurringContracts(contracts.contracts||[]);
  };

  useEffect(()=>{
    if(token&&user?.role==='BUYER'){
      refreshProcurementModes().catch(error=>setShoppingError(error.message));
    }
  },[token,user?.role]);

  const createCollectiveFromDraft = async request => {
    setShoppingBusy(true);setShoppingError('');
    try{
      const result=await procurementApi(`/api/v1/procurement/requests/${request.id}/collective`,{
        method:'POST',body:JSON.stringify({visibility:'PRIVATE_INVITE',minimum_buyers:Number(minimumBuyers)})
      });
      setCollectiveGroup(result.group);
      await refreshProcurementModes();
      toast.success('Private collective created. Every buyer must join with explicit quantities.');
    }catch(e){setShoppingError(e.message);}
    finally{setShoppingBusy(false);}
  };

  const inviteCollectiveBuyer = async () => {
    if(!collectiveGroup)return;
    setShoppingBusy(true);setShoppingError('');
    try{
      await procurementApi(`/api/v1/procurement/collectives/${collectiveGroup.id}/invitations`,{
        method:'POST',body:JSON.stringify({buyer_id:Number(inviteBuyerId)})
      });
      setInviteBuyerId('');
      toast.success('Verified business invited. No obligation until they explicitly join.');
    }catch(e){setShoppingError(e.message);}
    finally{setShoppingBusy(false);}
  };

  const joinCollective = async invite => {
    setShoppingBusy(true);setShoppingError('');
    try{
      const lines=(invite.items||[]).flatMap(item=>{
        const qty=joinQuantities[`${invite.group_id}:${item.id}`];
        return qty?[{request_item_id:item.id,quantity:qty}]:[];
      });
      if(!lines.length)throw Error('Choose quantities for at least one requested item.');
      await procurementApi(`/api/v1/procurement/collectives/${invite.group_id}/join`,{
        method:'POST',headers:{'X-Idempotency-Key':newRequestKey()},
        body:JSON.stringify({lines})
      });
      await refreshProcurementModes();
      toast.success('Your independent group participation has been recorded; no payment taken.');
    }catch(e){setShoppingError(e.message);}
    finally{setShoppingBusy(false);}
  };

  const createRecurringFromDraft = async request => {
    if(!recurringStart)throw setShoppingError('Choose a recurring start date.');
    setShoppingBusy(true);setShoppingError('');
    try{
      const cadence=request.frequency;
      const rule={
        cadence,timezone_name:'Asia/Karachi',local_run_time:recurringTime,
        starts_on:recurringStart,ends_on:recurringEnd||null,
        payment_policy:'EXPLICIT_PER_CYCLE',pricing_policy:'REQUOTE_EACH_CYCLE',
        ...(cadence!=='MONTHLY'?{weekday_number:recurringCadenceDay}
          :{month_day:recurringCadenceDay,month_end_policy:'LAST_DAY'})
      };
      await procurementApi(`/api/v1/procurement/requests/${request.id}/recurring`,{
        method:'POST',headers:{'X-Idempotency-Key':newRequestKey()},
        body:JSON.stringify(rule)
      });
      await refreshProcurementModes();
      toast.success('Recurring draft created. Activate only after reviewing the schedule.');
    }catch(e){setShoppingError(e.message);}
    finally{setShoppingBusy(false);}
  };

  const updateRecurringStatus=async(contract,action)=>{
    setShoppingBusy(true);setShoppingError('');
    try{
      await procurementApi(`/api/v1/procurement/recurring/${contract.id}/${action.toLowerCase()}`,{
        method:'POST',body:JSON.stringify({version_number:contract.version_number,
          explicit_consent:action==='ACTIVATE'})
      });
      await refreshProcurementModes();
      toast.success('Recurring schedule updated without an automatic payment.');
      if(recurringCyclesContract===contract.id)await loadActualRecurringCycles(contract.id);
    }catch(e){setShoppingError(e.message);}
    finally{setShoppingBusy(false);}
  };

  const previewRecurringCycles=async contractId=>{
    setShoppingBusy(true);setShoppingError('');
    try{
      const result=await procurementApi(`/api/v1/procurement/recurring/${contractId}/upcoming`);
      setRecurringUpcoming(result);
    }catch(e){setShoppingError(e.message);}
    finally{setShoppingBusy(false);}
  };

  // B6-J/K: private supplier bids and independent buyer consent.
  const prepareCollectiveCommitment=async groupId=>{
    setShoppingBusy(true);setShoppingError('');
    const signature=`group:${user.id}:${groupId}:prepare`;
    if(!awardIntents.current.has(signature))awardIntents.current.set(signature,'group-'+crypto.randomUUID());
    try{
      const result=await procurementApi(`/api/v1/procurement/collectives/${groupId}/commitment`,{method:'POST',headers:{'X-Idempotency-Key':awardIntents.current.get(signature)},body:JSON.stringify({payment_deadline_minutes:360})});
      toast.success(`Group orders prepared (${result.total_group_orders || result.orders?.length || 1}). Proceed to Orders to complete your individual payment.`);
      navigate('/orders');
    }catch(error){setShoppingError(error.message);}finally{setShoppingBusy(false);}
  };
  const leaveCollectiveGroup=async groupId=>{
    setShoppingBusy(true);setShoppingError('');
    try{
      const res = await procurementApi(`/api/v1/procurement/collectives/${groupId}/leave`,{method:'POST',body:'{}'});
      if (res?.group_status === 'PENDING_OWNERSHIP_TRANSFER') {
        toast.success('You left the group. Ownership transfer has been offered to eligible joined buyers.');
      } else if (res?.group_status === 'CANCELLED') {
        toast.success('You left the group. No eligible joined buyers remained, so the group was cancelled.');
      } else {
        toast.success('You have left the collective group before cutoff.');
      }
      await refreshProcurementModes();
    }catch(error){setShoppingError(error.message);}finally{setShoppingBusy(false);}
  };
  const acceptOwnershipTransfer=async groupId=>{
    setShoppingBusy(true);setShoppingError('');
    try{
      await procurementApi(`/api/v1/procurement/collectives/${groupId}/ownership-transfer/accept`,{
        method:'POST',headers:{'X-Idempotency-Key':newRequestKey()},body:'{}'
      });
      toast.success(`You are now the organizer for Group #${groupId}.`);
      await refreshProcurementModes();
    }catch(error){setShoppingError(error.message);}finally{setShoppingBusy(false);}
  };
  const declineOwnershipTransfer=async groupId=>{
    setShoppingBusy(true);setShoppingError('');
    try{
      const res = await procurementApi(`/api/v1/procurement/collectives/${groupId}/ownership-transfer/decline`,{
        method:'POST',body:'{}'
      });
      toast.success(res?.group_status==='CANCELLED'
        ? `Ownership declined. Group #${groupId} has been cancelled.`
        : `Ownership offer declined for Group #${groupId}.`);
      await refreshProcurementModes();
    }catch(error){setShoppingError(error.message);}finally{setShoppingBusy(false);}
  };
  const rejectCollectiveBid=async(groupId,bid)=>{
    setShoppingBusy(true);setShoppingError('');
    try{
      await procurementApi(`/api/v1/procurement/collectives/${groupId}/bids/${bid.id}/reject`,{
        method:'POST',headers:{'X-Idempotency-Key':newRequestKey()},
        body:JSON.stringify({bid_version_id:bid.bid_version_id})
      });
      toast.success(`Recorded rejection for Supplier #${bid.supplier_id} v${bid.current_version}.`);
    }catch(error){setShoppingError(error.message);}finally{setShoppingBusy(false);}
  };
  const counterofferCollectiveBid=async(groupId,bid)=>{
    const raw=window.prompt(`Enter numeric counteroffer unit price (PKR) for Supplier #${bid.supplier_id} v${bid.current_version}:`);
    if(!raw)return;
    setShoppingBusy(true);setShoppingError('');
    try{
      await procurementApi(`/api/v1/procurement/collectives/${groupId}/bids/${bid.id}/counteroffer`,{
        method:'POST',headers:{'X-Idempotency-Key':newRequestKey()},
        body:JSON.stringify({bid_version_id:bid.bid_version_id,proposed_unit_price:raw.trim()})
      });
      toast.success(`Numeric counteroffer (Rs. ${raw.trim()}) submitted.`);
    }catch(error){setShoppingError(error.message);}finally{setShoppingBusy(false);}
  };
  const confirmReviewedAward=async()=>{
    if(!awardConsent||!awardPreview||awardAddress.trim().length<8)return;
    setShoppingBusy(true);setShoppingError('');
    try{
      const recoveredResponse=await fetch(`/api/v1/procurement/requests/${compareRequestId}/award`,{headers:{Authorization:`Bearer ${token}`}});
      if(recoveredResponse.ok){const recovered=await recoveredResponse.json();if(recovered.data?.award?.orders?.length){navigate('/orders');return;}}
      else if(recoveredResponse.status!==404)throw Error('Unable to confirm whether an award already exists. Refresh before submitting.');
      if(Number(awardPreview.request_id)!==Number(compareRequestId)||!awardPreview.confirmed_selections?.every(line=>reviewedAwardLines[`${line.quote_id}:${line.request_item_id}:${line.version_number}`]))throw Error('Refresh and review every selected physical specification before confirming.');
      const payload={selections:awardPreview.confirmed_selections,accepted_total_payable:awardPreview.total_payable,buyer_total_confirmed:true,delivery_address:awardAddress.trim()};
      const signature=JSON.stringify([user.id,compareRequestId,payload]);
      if(!awardIntents.current.has(signature))awardIntents.current.set(signature,'award-'+crypto.randomUUID());
      await procurementApi(`/api/v1/procurement/requests/${compareRequestId}/award`,{method:'POST',headers:{'X-Idempotency-Key':awardIntents.current.get(signature)},body:JSON.stringify(payload)});
      navigate('/orders');
    }catch(error){
      try{const recovered=await procurementApi(`/api/v1/procurement/requests/${compareRequestId}/award`);if(recovered.award?.orders?.length){navigate('/orders');return;}}catch{/* Keep original error; no unconfirmed success. */}
      setShoppingError(error.message);
      toast.error(error.message);
    }finally{setShoppingBusy(false);}
  };
  const openGroupBidding=async groupId=>{
    setShoppingBusy(true);setShoppingError('');
    try{
      await procurementApi(`/api/v1/procurement/collectives/${groupId}/open-bidding`,{method:'POST'});
      toast.success('Qualified group is now accepting private supplier bids.');
      await refreshProcurementModes();
    }catch(e){setShoppingError(e.message);}
    finally{setShoppingBusy(false);}
  };
  const inviteGroupSupplier=async groupId=>{
    setShoppingBusy(true);setShoppingError('');
    try{
      await procurementApi(`/api/v1/procurement/collectives/${groupId}/supplier-invitations`,{
        method:'POST',body:JSON.stringify({supplier_id:Number(collectiveSupplierId)})
      });
      setCollectiveSupplierId('');
      toast.success('Verified supplier invited privately.');
    }catch(e){setShoppingError(e.message);}
    finally{setShoppingBusy(false);}
  };
  const showCollectiveBids=async groupId=>{
    setShoppingBusy(true);setShoppingError('');
    try{
      const data=await procurementApi(`/api/v1/procurement/collectives/${groupId}/bids`);
      setCollectiveBidGroupId(groupId);setCollectiveBids(data.bids||[]);
      setCollectiveApprovalPreview(null);
      setReplaceCollectiveConsent(false);
    }catch(e){setShoppingError(e.message);}
    finally{setShoppingBusy(false);}
  };
  const previewCollectiveBid=async(groupId,bidId)=>{
    setShoppingBusy(true);setShoppingError('');
    try{
      const data=await procurementApi(`/api/v1/procurement/collectives/${groupId}/bids/${bidId}/approval-preview`);
      setCollectiveApprovalPreview(data.preview);
    }catch(e){setShoppingError(e.message);}
    finally{setShoppingBusy(false);}
  };
  const qualifyCollectiveGroup=async(groupId,bidVersionId)=>{
    setShoppingBusy(true);setShoppingError('');
    try{
      const result=await procurementApi(
        `/api/v1/procurement/collectives/${groupId}/qualify`,{
          method:'POST',body:JSON.stringify({bid_version_id:bidVersionId})
        });
      toast.success('Collective qualified with independent buyer approvals. No payments created.');
      await refreshProcurementModes();
      setCollectiveApprovalPreview(null);
      return result.qualification;
    }catch(e){setShoppingError(e.message);}
    finally{setShoppingBusy(false);}
  };
  const acceptCollectivePreview=async()=>{
    const view=collectiveApprovalPreview;
    if(!view)return;
    setShoppingBusy(true);setShoppingError('');
    try{
      await procurementApi(`/api/v1/procurement/collectives/${view.group_id}/bids/${view.bid_id}/consent`,{
        method:'POST',
        headers:{'X-Idempotency-Key':newRequestKey()},
        body:JSON.stringify({bid_version_id:view.bid_version_id,
          total_preview:view.total_preview,physical_specifications_accepted:true,
          buyer_total_confirmed:true,replace_previous_consent:replaceCollectiveConsent})
      });
      toast.success('Your quote consent saved. No money charged or order created.');
      setCollectiveApprovalPreview(null);
    }catch(e){setShoppingError(e.message);}
    finally{setShoppingBusy(false);}
  };
  const refreshCollectiveSellerInbox=async()=>{
    if(!token||user?.role!=='SUPPLIER')return;
    try{
      const data=await procurementApi('/api/v1/procurement/supplier/collectives/invitations');
      setCollectiveSupplierInbox(data.invitations||[]);
    }catch(e){toast.error(e.message);}
  };
  const updateCollectiveSellerDraft=(groupId,patch)=>{
    setCollectiveSellerDrafts(old=>({...old,[groupId]:{...(old[groupId]||{}),...patch}}));
  };
  const submitCollectiveSupplierBid=async invitation=>{
    const draft=collectiveSellerDrafts[invitation.group_id]||{};
    const lines=(invitation.items||[]).flatMap(item=>{
      const row=draft.lines?.[item.request_item_id]||{};
      return row.supplier_listing_id&&row.unit_price&&row.min_aggregate_quantity
        ?[{request_item_id:item.request_item_id,
           supplier_listing_id:Number(row.supplier_listing_id),
           unit_price:row.unit_price,
           min_aggregate_quantity:row.min_aggregate_quantity}]:[];
    });
    if(!lines.length){toast.error('Choose at least one listing, unit price and group minimum.');return;}
    setQuoteBusy(true);
    try{
      await procurementApi(`/api/v1/procurement/supplier/collectives/${invitation.group_id}/bids`,{
        method:'POST',headers:{'X-Idempotency-Key':newRequestKey()},
        body:JSON.stringify({lines,
          delivery_fee_per_buyer:draft.delivery_fee_per_buyer||'0',
          valid_until:draft.valid_until
            ?new Date(draft.valid_until).toISOString()
            :new Date(Date.now()+24*3600000).toISOString()})
      });
      toast.success('Collective bid submitted with immutable supplier specifications.');
      await refreshCollectiveSellerInbox();
    }catch(e){toast.error(e.message);}
    finally{setQuoteBusy(false);}
  };

  // B6-M: no-charge recurring cycle draft preparation.
  const loadActualRecurringCycles=async contractId=>{
    setShoppingBusy(true);setShoppingError('');
    try{
      const data=await procurementApi(`/api/v1/procurement/recurring/${contractId}/cycles`);
      setRecurringCyclesContract(contractId);setRecurringCycles(data.cycles||[]);
    }catch(e){setShoppingError(e.message);}
    finally{setShoppingBusy(false);}
  };
  const scheduleRecurringCycles=async contractId=>{
    setShoppingBusy(true);setShoppingError('');
    try{
      await procurementApi(`/api/v1/procurement/recurring/${contractId}/cycles/schedule`,{
        method:'POST',body:JSON.stringify({limit:6})
      });
      await loadActualRecurringCycles(contractId);
      toast.success('Upcoming recurring proposals scheduled. No payments initiated.');
    }catch(e){setShoppingError(e.message);}
    finally{setShoppingBusy(false);}
  };
  const prepareRecurringDraft=async(contractId,cycleId)=>{
    setShoppingBusy(true);setShoppingError('');
    try{
      const result=await procurementApi(`/api/v1/procurement/recurring/${contractId}/cycles/${cycleId}/prepare`,{
        method:'POST',body:JSON.stringify({})
      });
      await loadActualRecurringCycles(contractId);
      await refreshRequests();
      toast.success(`Cycle shopping-list draft #${result.request_id} created. Review and publish it yourself.`);
    }catch(e){setShoppingError(e.message);}
    finally{setShoppingBusy(false);}
  };

  const refreshOpenRequests = async () => {
    if (!token || user?.role !== 'SUPPLIER') return;
    try {
      setOpenRequestsLoading(true);
      setOpenRequestsError('');
      const data = await procurementApi('/api/v1/procurement/supplier/open-requests');
      setOpenBuyerRequests(data.requests || []);
      setOpenRequestsMeta({
        eligible_supplier: data.eligible_supplier !== false,
        active_listings_count: Number(data.active_listings_count || 0),
        reason: data.reason || null,
      });
    } catch (err) {
      setOpenRequestsError(err.message || 'Could not load open buyer requests.');
    } finally {
      setOpenRequestsLoading(false);
    }
  };

  const submitOpenRequestQuote = async (openReq) => {
    const draft = supplierQuoteDrafts[openReq.id] || {};
    const lines = (openReq.items || []).flatMap((item) => {
      const row = draft.lines?.[item.id] || {};
      const selectedListing = row.supplier_listing_id || (item.matching_listings?.[0]?.id ? String(item.matching_listings[0].id) : '');
      return selectedListing && row.unit_price
        ? [{ request_item_id: item.id, supplier_listing_id: Number(selectedListing), quantity: item.quantity, unit_price: row.unit_price }]
        : [];
    });
    if (!lines.length) {
      toast.error('Select a compatible listing and enter your unit price in PKR.');
      return;
    }
    setQuoteBusy(true);
    try {
      await procurementApi(`/api/v1/procurement/supplier/requests/${openReq.id}/quotes`, {
        method: 'POST',
        headers: { 'X-Idempotency-Key': newRequestKey() },
        body: JSON.stringify({
          lines,
          delivery_fee: draft.delivery_fee || '0',
          delivery_lead_days: Number(draft.delivery_lead_days ?? 1),
          valid_until: draft.valid_until
            ? new Date(draft.valid_until).toISOString()
            : new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
          supplier_notes: draft.supplier_notes || undefined,
        }),
      });
      toast.success('Quotation submitted to buyer.');
      await Promise.all([refreshOpenRequests(), refreshMySmartQuotes()]);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setQuoteBusy(false);
    }
  };

  useEffect(()=>{
    if(!token||user?.role!=='SUPPLIER')return;
    refreshOpenRequests();
    refreshCollectiveSellerInbox();
    refreshSupplierInbox();
    refreshSupplierCounteroffers();
    refreshMySmartQuotes();
    fetch('/api/v1/catalog/families')
      .then(r=>r.json())
      .then(d=>setFamilyChoices((d.data?.families||[]).filter(x=>x.is_active&&x.approval_status==='APPROVED')))
      .catch(()=>{});
    procurementApi('/api/v1/listings/me')
      .then(data=>setCollectiveSupplierListings((data.listings||[])
        .filter(listing=>listing.status==='ACTIVE')))
      .catch(error=>toast.error(error.message));
  },[token,user?.role]);

  const resolveFamilyName = (familyId, fallbackName) => {
    if (fallbackName) return fallbackName;
    const fromCatalog = familyChoices.find((f) => Number(f.id) === Number(familyId))?.name;
    if (fromCatalog) return fromCatalog;
    const fromListings = collectiveSupplierListings.find((l) => Number(l.family_id) === Number(familyId))?.family_name;
    if (fromListings) return fromListings;
    return familyId ? `Product #${familyId}` : 'Product';
  };

  return (
    <AppShell>
      <div id="smart-procurement-hub" className="miljor-smart-hub miljor-fade-up max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 w-full">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-4 mb-6">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[var(--text-primary)]">
              Sourcing Hub
            </h1>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1">
              {user?.role === 'SUPPLIER'
                ? 'Manage requests, bids and quotations'
                : 'Request wholesale quotes and schedule deliveries'}
            </p>
          </div>
        </div>

        {user?.role === 'BUYER' && (
          <section className="mb-8 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 sm:p-6 shadow-xs space-y-5" aria-label="Sourcing Hub">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3.5">
              <div className="flex flex-wrap gap-2">
                {[
                  { id: 'requests', label: 'My Requests & Quotes', count: savedRequests.length },
                  { id: 'create', label: activeRequest ? 'Edit Draft' : 'Create Request' },
                  { id: 'advanced', label: 'Collective & Recurring', count: recurringContracts.length + myCollectiveInvites.length },
                ].map((tab) => {
                  const isActive = buyerTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setBuyerTab(tab.id)}
                      className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                        isActive
                          ? 'bg-[var(--brand-accent)] text-[#17332a] shadow-xs'
                          : 'border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <span>{tab.label}</span>
                      {typeof tab.count === 'number' && (
                        <span className={`px-1.5 py-0.5 rounded-full text-[10px] tabular-nums ${
                          isActive ? 'bg-[#17332a]/15 text-[#17332a]' : 'bg-[var(--bg-surface)] text-[var(--text-muted)]'
                        }`}>
                          {tab.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={refreshRequests}
                className="miljor-btn-outline rounded-xl px-3 py-1.5 text-xs font-medium cursor-pointer"
              >
                Refresh
              </button>
            </div>
            {user?.role === 'BUYER' && (!user.is_verified || !['VERIFIED', 'EMAIL_VERIFIED'].includes(user.verification_status)) && (
              <div role="status" className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 text-sm text-[var(--text-primary)]">
                Verify your buyer account email before publishing procurement requests.{' '}
                <Link to="/verify-email" state={{ email: user.email }} className="font-semibold underline text-[var(--brand-accent)]">
                  Verify email
                </Link>
              </div>
            )}
            {shoppingError && <p role="alert" className="text-sm text-red-600">{shoppingError}</p>}

            {buyerTab === 'create' && (<>
            <div className="border-b border-[var(--border-subtle)] pb-3">
              <h2 className="text-base sm:text-lg font-semibold tracking-tight text-[var(--text-primary)]">New Sourcing List</h2>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">Solo or collective buying · No charge until you confirm an offer</p>
            </div>
            <div className="grid sm:grid-cols-2 gap-3.5">
              <label className="text-xs font-semibold">Purchasing Mode
                <select value={buyerMode}
                  onChange={e=>{setBuyerMode(e.target.value);if(e.target.value==='COLLECTIVE')setPurchaseCadence('ONE_TIME');}}
                  className="block w-full p-2 mt-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                  <option value="SINGLE_BUYER">Solo Business</option>
                  <option value="COLLECTIVE">Collective Businesses</option>
                </select>
              </label>
              <label className="text-xs font-semibold">Schedule
                <select value={purchaseCadence} onChange={e=>setPurchaseCadence(e.target.value)}
                  className="block w-full p-2 mt-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                  <option value="ONE_TIME">One-Time Order</option>
                  <option value="WEEKLY" disabled={buyerMode==='COLLECTIVE'}>Weekly</option>
                  <option value="BIWEEKLY" disabled={buyerMode==='COLLECTIVE'}>Every Two Weeks</option>
                  <option value="MONTHLY" disabled={buyerMode==='COLLECTIVE'}>Monthly</option>
                </select>
              </label>
            </div>
            {buyerMode==='COLLECTIVE' && (
              <div className="grid sm:grid-cols-2 gap-3">
                <label className="text-xs font-semibold">Group join cutoff (Pakistan local time)
                  <input type="datetime-local" value={joinDeadline}
                    onChange={e=>setJoinDeadline(e.target.value)}
                    className="block w-full p-2 mt-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"/>
                </label>
                <label className="text-xs font-semibold">Minimum participating businesses
                  <input type="number" min="2" max="1000" value={minimumBuyers}
                    onChange={e=>setMinimumBuyers(Number(e.target.value))}
                    className="block w-full p-2 mt-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"/>
                </label>
                <p className="sm:col-span-2 text-xs text-[var(--text-secondary)]">
                  Invited businesses confirm their own quantities independently before supplier bids open.
                </p>
              </div>
            )}
            {buyerMode==='SINGLE_BUYER' && purchaseCadence!=='ONE_TIME' && (
              <div className="grid sm:grid-cols-2 gap-3">
                <label className="text-xs font-semibold">
                  {purchaseCadence!=='MONTHLY'?'Day of week (0 Sun, 1 Mon)':'Day of month (1–31)'}
                  <input type="number" min={purchaseCadence!=='MONTHLY'?0:1}
                    max={purchaseCadence!=='MONTHLY'?6:31} value={recurringCadenceDay}
                    onChange={e=>setRecurringCadenceDay(e.target.value)}
                    className="block w-full p-2 mt-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"/>
                </label>
                <label className="text-xs font-semibold">Local time (Pakistan)
                  <input type="time" value={recurringTime}
                    onChange={e=>setRecurringTime(e.target.value)}
                    className="block w-full p-2 mt-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"/>
                </label>
                <label className="text-xs font-semibold">Start date
                  <input type="date" value={recurringStart}
                    onChange={e=>setRecurringStart(e.target.value)}
                    className="block w-full p-2 mt-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"/>
                </label>
                <label className="text-xs font-semibold">End date (optional)
                  <input type="date" value={recurringEnd}
                    onChange={e=>setRecurringEnd(e.target.value)}
                    className="block w-full p-2 mt-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"/>
                </label>
                <p className="sm:col-span-2 text-xs text-[var(--text-muted)]">
                  Every cycle requires fresh pricing and explicit payment approval. No automatic charges.
                </p>
              </div>
            )}
            <div className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-[var(--text-primary)]">
                  Products ({shoppingList.length})
                </p>
                <button
                  type="button"
                  disabled={shoppingBusy || shoppingList.length >= 50}
                  onClick={() => setShoppingList(old => [...old, emptyItem()])}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--brand-accent)]/50 bg-[var(--brand-accent)]/10 px-3.5 py-1.5 text-xs font-semibold text-[var(--brand-accent)] hover:bg-[var(--brand-accent)]/15 transition-colors disabled:opacity-40 cursor-pointer"
                >
                  <Plus size={14} /> Add Product
                </button>
              </div>

              {shoppingList.map((item, index) => {
                const selectedFamily = familyChoices.find((f) => String(f.id) === String(item.family_id));
                const productName = selectedFamily?.name || '';
                const hasFamily = Boolean(item.family_id);
                const hasQty = Boolean(item.quantity && Number(item.quantity) > 0);
                const hasUnit = Boolean(item.unit);
                return (
                  <div
                    key={index}
                    className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded-lg text-[11px] font-semibold tabular-nums bg-[var(--brand-accent)]/15 text-[var(--brand-accent)]">
                          {index + 1}
                        </span>
                        <span className="text-sm font-semibold text-[var(--text-primary)]">
                          {selectedFamily ? selectedFamily.name : 'Select product'}
                        </span>
                        {item.target_price_pkr && (
                          <span className="px-2 py-0.5 rounded-lg text-[11px] font-medium bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] tabular-nums">
                            PKR {Number(item.target_price_pkr).toLocaleString()} / {item.unit}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={shoppingList.length === 1 || shoppingBusy}
                        onClick={() => setShoppingList(old => old.filter((_, i) => i !== index))}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:border-rose-400/50 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 transition-all disabled:opacity-35 cursor-pointer"
                        aria-label={`Remove item ${index + 1}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Remove</span>
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                      <label className="sm:col-span-5 text-xs font-medium text-[var(--text-secondary)]">
                        Product family <span className="text-[var(--brand-accent)]">*</span>
                        <select
                          required
                          value={item.family_id}
                          onChange={e => setShoppingList(old => old.map((row, i) => i === index ? { ...row, family_id: e.target.value, unit: availableUnits(e.target.value)[0] || 'kg' } : row))}
                          className={`block w-full p-2.5 mt-1 rounded-xl border bg-[var(--bg-surface)] text-sm text-[var(--text-primary)] transition-colors focus:outline-none focus:border-[var(--brand-accent)] focus:ring-1 focus:ring-[var(--brand-accent)]/30 ${
                            hasFamily ? 'border-[var(--brand-accent)]/60' : 'border-[var(--border-subtle)]'
                          }`}
                        >
                          <option value="">Choose product</option>
                          {familyChoices.map(family => <option key={family.id} value={family.id}>{family.name}</option>)}
                        </select>
                      </label>
                      <label className="sm:col-span-4 text-xs font-medium text-[var(--text-secondary)]">
                        Quantity <span className="text-[var(--brand-accent)]">*</span>
                        <input
                          type="number"
                          min="0.0001"
                          step="any"
                          placeholder="e.g. 50"
                          value={item.quantity}
                          onChange={e => setShoppingList(old => old.map((row, i) => i === index ? { ...row, quantity: e.target.value } : row))}
                          className={`block w-full p-2.5 mt-1 rounded-xl border bg-[var(--bg-surface)] text-sm text-[var(--text-primary)] tabular-nums transition-colors focus:outline-none focus:border-[var(--brand-accent)] focus:ring-1 focus:ring-[var(--brand-accent)]/30 ${
                            hasQty ? 'border-[var(--brand-accent)]/60' : 'border-[var(--border-subtle)]'
                          }`}
                        />
                      </label>
                      <label className="sm:col-span-3 text-xs font-medium text-[var(--text-secondary)]">
                        Unit <span className="text-[var(--brand-accent)]">*</span>
                        <select
                          value={item.unit}
                          onChange={e => setShoppingList(old => old.map((row, i) => i === index ? { ...row, unit: e.target.value } : row))}
                          className={`block w-full p-2.5 mt-1 rounded-xl border bg-[var(--bg-surface)] text-sm text-[var(--text-primary)] transition-colors focus:outline-none focus:border-[var(--brand-accent)] focus:ring-1 focus:ring-[var(--brand-accent)]/30 ${
                            hasUnit ? 'border-[var(--brand-accent)]/60' : 'border-[var(--border-subtle)]'
                          }`}
                        >
                          {availableUnits(item.family_id).map(unit => <option key={unit} value={unit}>{unit}</option>)}
                        </select>
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                      <label className="sm:col-span-5 text-xs font-medium text-[var(--text-secondary)]">
                        <span className="flex items-center justify-between gap-2">
                          <span>{productName ? `Target price · ${productName}` : 'Target price'}</span>
                          <span className="text-[11px] font-medium text-[var(--text-muted)]">PKR / {item.unit}</span>
                        </span>
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          value={item.target_price_pkr || ''}
                          onChange={e => setShoppingList(old => old.map((row, i) => i === index ? { ...row, target_price_pkr: e.target.value } : row))}
                          placeholder="Optional · e.g. 320"
                          className="block w-full p-2.5 mt-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)] tabular-nums transition-colors focus:outline-none focus:border-[var(--brand-accent)] focus:ring-1 focus:ring-[var(--brand-accent)]/30"
                        />
                      </label>
                      <label className="sm:col-span-7 text-xs font-medium text-[var(--text-secondary)]">
                        <span className="flex items-center justify-between gap-2">
                          <span>{productName ? `Packaging & grade · ${productName}` : 'Packaging & grade'}</span>
                          <span className="text-[11px] text-[var(--text-muted)]">Optional</span>
                        </span>
                        <input
                          value={item.requirements}
                          maxLength={2000}
                          placeholder="e.g. Grade A, 25kg PP bag"
                          onChange={e => setShoppingList(old => old.map((row, i) => i === index ? { ...row, requirements: e.target.value } : row))}
                          className="block w-full p-2.5 mt-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)] transition-colors focus:outline-none focus:border-[var(--brand-accent)] focus:ring-1 focus:ring-[var(--brand-accent)]/30"
                        />
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-3.5">
              <p className="text-xs font-semibold text-[var(--text-primary)]">
                Delivery &amp; Schedule
              </p>
              <div className="grid sm:grid-cols-2 gap-3.5">
                {deliveryAddresses.length > 0 && (
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    <span className="flex items-center justify-between gap-2">
                      <span>Saved address</span>
                      <span className="text-[11px] text-[var(--text-muted)]">Optional</span>
                    </span>
                    <select
                      value={chosenAddress}
                      onChange={(e) => {
                        const picked = deliveryAddresses.find((a) => String(a.id) === String(e.target.value));
                        if (picked) {
                          setChosenAddress(String(picked.id));
                          setDeliveryArea(
                            [
                              picked.society_area,
                              picked.cluster_name || (picked.cluster_id ? `Cluster #${picked.cluster_id}` : ''),
                              picked.full_address,
                            ]
                              .filter(Boolean)
                              .join(', ')
                          );
                        } else {
                          setChosenAddress('');
                        }
                      }}
                      className="block w-full p-2.5 mt-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)] transition-colors focus:outline-none focus:border-[var(--brand-accent)] focus:ring-1 focus:ring-[var(--brand-accent)]/30"
                    >
                      <option value="">Select saved address</option>
                      {deliveryAddresses.map((addr) => (
                        <option key={addr.id} value={addr.id}>
                          {[
                            addr.society_area,
                            addr.cluster_name || (addr.cluster_id ? `Cluster #${addr.cluster_id}` : ''),
                            addr.full_address,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  Delivery area <span className="text-[var(--brand-accent)]">*</span>
                  <input value={deliveryArea} maxLength={255} placeholder="e.g. Johar Town, Lahore"
                    onChange={e => setDeliveryArea(e.target.value)}
                    className={`block w-full p-2.5 mt-1 rounded-xl border bg-[var(--bg-surface)] text-sm text-[var(--text-primary)] transition-colors focus:outline-none focus:border-[var(--brand-accent)] focus:ring-1 focus:ring-[var(--brand-accent)]/30 ${
                      deliveryArea.trim() ? 'border-[var(--brand-accent)]/60' : 'border-[var(--border-subtle)]'
                    }`} />
                </label>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  <span className="flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-[var(--brand-accent)]" />
                    <span>Quote deadline (PKT) <span className="text-[var(--brand-accent)]">*</span></span>
                  </span>
                  <input
                    type="datetime-local"
                    value={quoteDeadline}
                    onChange={e => setQuoteDeadline(e.target.value)}
                    className={`miljor-datetime-input block w-full px-3.5 py-2.5 mt-1 rounded-xl border bg-[var(--bg-surface)] text-sm font-medium tabular-nums tracking-wide transition-colors focus:outline-none focus:border-[var(--brand-accent)] focus:ring-1 focus:ring-[var(--brand-accent)]/30 ${
                      quoteDeadline ? 'border-[var(--brand-accent)]/60' : 'border-[var(--border-subtle)]'
                    }`}
                  />
                </label>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  <span className="flex items-center justify-between gap-2">
                    <span>Required delivery</span>
                    <span className="text-[11px] text-[var(--text-muted)]">Optional</span>
                  </span>
                  <input
                    type="date"
                    value={requiredDeliveryDate}
                    onChange={e => setRequiredDeliveryDate(e.target.value)}
                    className="miljor-datetime-input block w-full p-2.5 mt-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-sm transition-colors focus:outline-none focus:border-[var(--brand-accent)] focus:ring-1 focus:ring-[var(--brand-accent)]/30"
                  />
                </label>
              </div>
            </div>
            <label
              className={`flex items-center justify-between gap-4 rounded-2xl border px-4 py-3.5 cursor-pointer transition-all ${
                openToSuppliers
                  ? 'border-[var(--brand-accent)]/45 bg-[var(--bg-card)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-default)]'
              }`}
            >
              <div className="flex items-center gap-3.5">
                <input
                  type="checkbox"
                  checked={openToSuppliers}
                  onChange={e => setOpenToSuppliers(e.target.checked)}
                  className="sr-only"
                />
                <span
                  aria-hidden="true"
                  className={`w-[18px] h-[18px] rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                    openToSuppliers
                      ? 'bg-[var(--brand-accent)] border-[var(--brand-accent)] text-[#17332a]'
                      : 'bg-[var(--bg-surface)] border-[var(--border-default)] text-transparent'
                  }`}
                >
                  <Check className="w-3 h-3 stroke-[2.5]" />
                </span>
                <div className="space-y-0.5">
                  <span className="block text-xs font-semibold tracking-tight text-[var(--text-primary)]">
                    Verified Supplier Access
                  </span>
                  <span className="block text-[11px] text-[var(--text-secondary)]">
                    Allow verified suppliers to quote while keeping your business details confidential
                  </span>
                </div>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium border shrink-0 transition-colors ${
                  openToSuppliers
                    ? 'border-[var(--brand-accent)]/35 bg-[var(--brand-accent)]/10 text-[var(--brand-accent)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    openToSuppliers ? 'bg-[var(--brand-accent)]' : 'bg-[var(--text-muted)]'
                  }`}
                />
                {openToSuppliers ? 'Open' : 'Invite only'}
              </span>
            </label>
            <div className="flex flex-wrap gap-2.5 pt-1">
              <button type="button" disabled={shoppingBusy}
                onClick={()=>submitShoppingList(false)}
                className="miljor-btn-outline rounded-xl px-4 py-2.5 text-xs font-semibold disabled:opacity-50 cursor-pointer">
                {shoppingBusy?'Saving...':'Save Draft'}
              </button>
              <button type="button" disabled={shoppingBusy||!quoteDeadline||buyerMode!=='SINGLE_BUYER'||purchaseCadence!=='ONE_TIME'}
                onClick={()=>submitShoppingList(true)}
                className="landing-gradient-cta rounded-xl px-5 py-2.5 bg-[var(--brand-accent)] text-[#17332a] text-xs font-semibold disabled:opacity-50 cursor-pointer">
                Publish Shopping List
              </button>
              {activeRequest && <button type="button" disabled={shoppingBusy}
                onClick={()=>{setActiveRequest(null);setShoppingList([emptyItem()]);setDeliveryArea('');setQuoteDeadline('');setShoppingError('');}}
                className="miljor-btn-outline rounded-xl px-4 py-2.5 text-xs font-semibold cursor-pointer">Start New</button>}
            </div>
            {convertingLegacy && (
              <div className="rounded-xl border border-[var(--brand-accent)]/40 bg-[var(--bg-surface)] p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>
                  Legacy request <strong>{convertingLegacy.request_code}</strong> ({convertingLegacy.commodity_name} · {convertingLegacy.target_quantity} {convertingLegacy.target_unit}) cannot be auto-converted because legacy conversion is retired. Submit a new Sourcing Hub draft above.
                </span>
                <button type="button" disabled={shoppingBusy} onClick={() => setConvertingLegacy(null)} className="underline text-[var(--text-muted)]">
                  Dismiss
                </button>
              </div>
            )}
            </>)}
            {buyerTab === 'requests' && (<>
            {savedRequests.length === 0 && archivedRequests.length === 0 && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 text-center space-y-3">
                <p className="text-sm font-medium text-[var(--text-primary)]">No sourcing requests yet</p>
                <p className="text-xs text-[var(--text-muted)]">Create your first wholesale request to receive competitive supplier quotations.</p>
                <button
                  type="button"
                  onClick={() => setBuyerTab('create')}
                  className="landing-gradient-cta rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
                >
                  + Create Request
                </button>
              </div>
            )}
            {(savedRequests.length > 0 || archivedRequests.length > 0) && (
              <div className="space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-[var(--text-primary)]">My Shopping Requests</p>
                  <div className="inline-flex rounded-xl border border-[var(--border-subtle)] p-1 bg-[var(--bg-card)] text-xs gap-1">
                    <button
                      type="button"
                      onClick={() => setRequestViewTab('active')}
                      className={`px-3 py-1.5 rounded-lg font-semibold transition-colors cursor-pointer ${
                        requestViewTab === 'active'
                          ? 'bg-[var(--brand-accent)] text-[#17332a] shadow-xs'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      Active ({savedRequests.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setRequestViewTab('archived')}
                      className={`px-3 py-1.5 rounded-lg font-semibold transition-colors cursor-pointer ${
                        requestViewTab === 'archived'
                          ? 'bg-[var(--brand-accent)] text-[#17332a] shadow-xs'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      Archived ({archivedRequests.length})
                    </button>
                  </div>
                </div>
                {requestViewTab === 'archived' ? (
                  archivedRequests.length === 0 ? (
                    <p className="text-xs text-[var(--text-muted)] py-2">No archived requests.</p>
                  ) : (
                    <div className="space-y-2.5">
                      {archivedRequests.map((request) => (
                        <div key={request.id} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 flex flex-wrap items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-mono font-semibold text-[var(--text-primary)]">{request.request_code}</span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold border miljor-badge-pending">{request.status}</span>
                            {request.delivery_area && <span className="text-[var(--text-secondary)]">· {request.delivery_area}</span>}
                          </div>
                          <button
                            type="button"
                            disabled={shoppingBusy}
                            onClick={() => restoreShoppingRequest(request)}
                            className="miljor-btn-outline rounded-xl px-3.5 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-40"
                          >
                            Restore
                          </button>
                        </div>
                      ))}
                    </div>
                  )
                ) : (
                <div className="space-y-2.5">
                  {savedRequests.map(request => (
                    <div key={request.id} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-[var(--text-primary)]">{request.request_code}</span>
                          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-semibold border miljor-badge-pending">
                            {request.status}
                          </span>
                          {request.delivery_area && (
                            <span className="text-xs text-[var(--text-secondary)]">· {request.delivery_area}</span>
                          )}
                        </div>
                        {request.notes && request.notes.includes('Target Prices:') && (
                          <p className="text-[11px] text-[var(--text-muted)]">{request.notes}</p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {request.status==='DRAFT' &&
                          <button type="button" disabled={shoppingBusy} onClick={()=>loadShoppingDraft(request.id)}
                            className="miljor-btn-primary px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer">Edit Draft</button>}
                        {request.status==='DRAFT'&&request.ownership==='COLLECTIVE'&&request.frequency==='ONE_TIME' &&
                          <button type="button" disabled={shoppingBusy} onClick={()=>createCollectiveFromDraft(request)}
                            className="landing-gradient-cta px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer">Set Up Private Group</button>}
                        {request.status==='DRAFT'&&request.ownership==='SINGLE_BUYER'&&request.frequency!=='ONE_TIME' &&
                          <button type="button" disabled={shoppingBusy} onClick={()=>createRecurringFromDraft(request)}
                            className="landing-gradient-cta px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer">Create Schedule</button>}
                        {request.status==='OPEN' &&
                          <button type="button" disabled={matchingBusy} onClick={()=>viewSupplierMatches(request.id)}
                            className="miljor-btn-primary px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer">Find Suppliers</button>}
                        {request.status==='OPEN' &&
                          <button type="button" disabled={quoteBusy} onClick={()=>viewBuyerQuotes(request.id)}
                            className="miljor-btn-primary px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer">View Quotes</button>}
                        {request.status==='OPEN' &&
                          <button type="button" disabled={quoteBusy} onClick={()=>viewSmartComparison(request.id)}
                            className="landing-gradient-cta px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer">Compare Offers</button>}
                        {request.status==='OPEN' &&
                          <button
                            type="button"
                            disabled={shoppingBusy}
                            onClick={() => closeShoppingRequest(request)}
                            className="miljor-btn-outline rounded-xl px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-40"
                          >
                            Close
                          </button>}
                        {['DRAFT', 'CLOSED', 'EXPIRED'].includes(request.status) && (
                          <button
                            type="button"
                            disabled={shoppingBusy}
                            onClick={() => archiveShoppingRequest(request)}
                            className="miljor-btn-outline rounded-xl px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-40"
                          >
                            Archive
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={shoppingBusy}
                          onClick={() => deleteShoppingRequest(request)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:border-rose-400/50 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 transition-all cursor-pointer disabled:opacity-40"
                          title="Delete request"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Delete</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                )}
              </div>
            )}
            </>)}
            {buyerTab === 'advanced' && (<>
            {legacyRequests.length === 0 && !collectiveGroup && myCollectiveInvites.length === 0 && recurringContracts.length === 0 && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 text-center space-y-2">
                <p className="text-sm font-medium text-[var(--text-primary)]">No collective pools or recurring schedules yet</p>
                <p className="text-xs text-[var(--text-muted)]">Switch Purchasing Mode or Schedule in Create Request to set up a group buy or recurring schedule.</p>
              </div>
            )}
            {legacyRequests.length>0 && (
              <div className="border-t border-[var(--border-subtle)] pt-4 space-y-2.5">
                <p className="text-sm font-semibold text-[var(--text-primary)]">Legacy Demand Requests</p>
                <div className="space-y-2">
                  {legacyRequests.map(legacy=>(
                    <div key={`legacy-${legacy.id}`} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-[var(--text-secondary)]">
                        <span className="inline-block rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] font-semibold mr-2">LEGACY</span>
                        {legacy.request_code} · {legacy.commodity_name} · {legacy.target_quantity} {legacy.target_unit} · {legacy.status}
                      </span>
                      <button type="button" disabled={shoppingBusy} onClick={()=>reviewLegacyRequest(legacy)}
                        className="miljor-btn-outline rounded-xl px-3 py-1.5 text-xs font-semibold cursor-pointer">Review &amp; Convert</button>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {collectiveGroup && (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-[var(--text-primary)]">Private Group #{collectiveGroup.id}</p>
                  <button type="button" className="miljor-btn-outline rounded-xl px-3 py-1 text-xs font-medium cursor-pointer" onClick={()=>setCollectiveGroup(null)}>
                    Close
                  </button>
                </div>
                <p className="text-xs text-[var(--text-muted)]">
                  Organizer must join too. Invitations do not authorize orders or payments.
                </p>
                <label className="block text-xs font-semibold text-[var(--text-secondary)]">Invite verified business by buyer ID
                  <div className="flex gap-2 mt-1">
                    <input type="number" min="1" value={inviteBuyerId}
                      onChange={e=>setInviteBuyerId(e.target.value)}
                      className="w-full p-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-sm"/>
                    <button type="button" disabled={shoppingBusy||!inviteBuyerId}
                      onClick={inviteCollectiveBuyer}
                      className="miljor-btn-primary px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-40">
                      Invite
                    </button>
                  </div>
                </label>
                <div className="border-t border-[var(--border-subtle)] pt-3 space-y-2.5">
                  <p className="text-xs font-semibold text-[var(--text-primary)]">Supplier bidding</p>
                  <p className="text-xs text-[var(--text-muted)]">At least two buyers must consent before supplier bids open.</p>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" disabled={shoppingBusy}
                      onClick={()=>openGroupBidding(collectiveGroup.id)}
                      className="miljor-btn-outline rounded-xl px-3.5 py-1.5 text-xs font-semibold cursor-pointer">Open Supplier Bids</button>
                    <button type="button" disabled={shoppingBusy}
                      onClick={()=>showCollectiveBids(collectiveGroup.id)}
                      className="miljor-btn-primary rounded-xl px-3.5 py-1.5 text-xs font-semibold cursor-pointer">View Bids</button>
                  </div>
                  <label className="block text-xs font-semibold text-[var(--text-secondary)]">Invite supplier by ID
                    <div className="flex gap-2 mt-1">
                      <input type="number" min="1" value={collectiveSupplierId}
                        onChange={e=>setCollectiveSupplierId(e.target.value)}
                        className="w-full p-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-sm"/>
                      <button type="button" disabled={shoppingBusy||!collectiveSupplierId}
                        onClick={()=>inviteGroupSupplier(collectiveGroup.id)}
                        className="miljor-btn-primary px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-40">Invite</button>
                    </div>
                  </label>
                </div>
              </div>
            )}
            {myCollectiveInvites.length>0 && (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-3">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">My Collective Invitations</h3>
                {myCollectiveInvites.map(invite=>(
                  <div key={invite.participant_id} className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
                    <p className="text-xs font-semibold text-[var(--text-primary)]">
                      Group #{invite.group_id} · {invite.status} · {invite.group_status}{invite.is_organizer ? ' · Organizer' : ''} · Join by {String(invite.join_deadline)}
                      {invite.invitation_expires_at && invite.status === 'INVITED' ? ` · Invite expires ${String(invite.invitation_expires_at)}` : ''}
                    </p>
                    {invite.group_status==='PENDING_OWNERSHIP_TRANSFER' && invite.ownership_transfer?.can_accept && (
                      <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 space-y-2">
                        <p className="text-xs text-[var(--text-secondary)]">
                          The previous organizer left Group #{invite.group_id}. Explicit acceptance is required to transfer organizer ownership.
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button type="button" disabled={shoppingBusy}
                            onClick={()=>acceptOwnershipTransfer(invite.group_id)}
                            className="miljor-btn-primary rounded-xl px-3.5 py-1.5 text-xs font-semibold cursor-pointer">Accept Organizer Ownership</button>
                          <button type="button" disabled={shoppingBusy}
                            onClick={()=>declineOwnershipTransfer(invite.group_id)}
                            className="miljor-btn-outline rounded-xl px-3.5 py-1.5 text-xs font-semibold cursor-pointer">Decline Ownership</button>
                        </div>
                      </div>
                    )}
                    {invite.status==='JOINED'&&invite.group_status==='FORMING' &&
                      <button type="button" disabled={shoppingBusy}
                        onClick={()=>leaveCollectiveGroup(invite.group_id)}
                        className="miljor-btn-outline rounded-xl px-3.5 py-1.5 text-xs font-semibold cursor-pointer">Leave Group</button>}
                    {invite.status==='JOINED'&&invite.group_status==='QUOTING' &&
                      <button type="button" disabled={shoppingBusy}
                        onClick={()=>showCollectiveBids(invite.group_id)}
                        className="miljor-btn-primary rounded-xl px-3.5 py-1.5 text-xs font-semibold cursor-pointer">View Private Bids</button>}
                    {invite.status==='LOCKED'&&invite.group_status==='QUALIFIED'&&<div className="text-xs space-y-2">
                      <p className="text-[var(--text-secondary)]">Each buyer creates and pays only their own order. Supplier preparation waits for the approved group to be funded.</p>
                      <button type="button" disabled={shoppingBusy} onClick={()=>prepareCollectiveCommitment(invite.group_id)} className="landing-gradient-cta rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer">Prepare My Group Order</button>
                    </div>}
                    {invite.status==='INVITED'&&invite.group_status==='FORMING' && <>
                      {(invite.items||[]).map(item=>(
                        <label key={item.id} className="block text-xs font-semibold text-[var(--text-secondary)]">
                          Product family #{item.family_id} · {item.unit}
                          {item.requirements?' · '+item.requirements:''}
                          <input inputMode="decimal" placeholder="Your own quantity"
                            value={joinQuantities[`${invite.group_id}:${item.id}`]||''}
                            onChange={e=>setJoinQuantities(old=>({
                              ...old,[`${invite.group_id}:${item.id}`]:e.target.value
                            }))}
                            className="block w-full p-2.5 mt-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-sm"/>
                        </label>
                      ))}
                      <button type="button" disabled={shoppingBusy} onClick={()=>joinCollective(invite)}
                        className="landing-gradient-cta rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50 cursor-pointer">
                        Confirm My Quantities (No Payment)
                      </button>
                    </>}
                  </div>
                ))}
              </div>
            )}
            {collectiveBidGroupId && (
              <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-3" aria-label="Collective supplier bids">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">Group #{collectiveBidGroupId} — Private Bids</h3>
                  <button type="button" className="miljor-btn-outline rounded-xl px-3 py-1 text-xs font-medium cursor-pointer"
                    onClick={()=>{setCollectiveBidGroupId(null);setCollectiveApprovalPreview(null);}}>
                    Close
                  </button>
                </div>
                {collectiveBids.length===0 &&
                  <p className="text-xs text-[var(--text-muted)]">No eligible supplier bid submitted yet.</p>}
                {collectiveBids.map(bid=>(
                  <div key={bid.id} className="border-t border-[var(--border-subtle)] pt-3 space-y-2">
                    <p className="text-xs font-semibold text-[var(--text-primary)]">Supplier #{bid.supplier_id} · v{bid.current_version} · {bid.status}</p>
                    <p className="text-xs text-[var(--text-muted)]">
                      {bid.full_snapshot?.coverage} · Group items Rs. {bid.full_snapshot?.aggregate_item_subtotal}
                      · Delivery per buyer Rs. {bid.full_snapshot?.delivery_fee_per_buyer}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" disabled={shoppingBusy||bid.status!=='ACTIVE'}
                        onClick={()=>previewCollectiveBid(collectiveBidGroupId,bid.id)}
                        className="miljor-btn-primary rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50 cursor-pointer">
                        Review Terms
                      </button>
                      <button type="button" disabled={shoppingBusy||bid.status!=='ACTIVE'}
                        onClick={()=>counterofferCollectiveBid(collectiveBidGroupId,bid)}
                        className="miljor-btn-outline rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50 cursor-pointer">
                        Counteroffer
                      </button>
                      <button type="button" disabled={shoppingBusy||bid.status!=='ACTIVE'}
                        onClick={()=>rejectCollectiveBid(collectiveBidGroupId,bid)}
                        className="miljor-btn-outline rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50 cursor-pointer">
                        Reject Bid
                      </button>
                      {Number(collectiveGroup?.id)===Number(collectiveBidGroupId) &&
                        <button type="button" disabled={shoppingBusy||bid.status!=='ACTIVE'}
                          onClick={()=>qualifyCollectiveGroup(collectiveBidGroupId,bid.bid_version_id)}
                          className="miljor-btn-outline rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50 cursor-pointer">
                          Qualify Group
                        </button>}
                    </div>
                  </div>
                ))}
                {collectiveApprovalPreview && (
                  <div className="border-t border-[var(--border-subtle)] pt-3 space-y-2.5">
                    <h4 className="text-sm font-semibold text-[var(--text-primary)]">Your Individual Quotation Preview</h4>
                    {(collectiveApprovalPreview.items||[]).map(item=>(
                      <p key={item.request_item_id} className="text-xs text-[var(--text-secondary)]">
                        {item.physical_snapshot?.title||'Supplier SKU'} ·
                        {item.quantity} {item.purchasing_unit} ·
                        Grade {item.physical_snapshot?.quality_grade||'Supplier specified'} ·
                        Rs. {item.subtotal}
                      </p>
                    ))}
                    <p className="text-xs text-[var(--text-muted)]">
                      Items Rs. {collectiveApprovalPreview.item_subtotal} +
                      Delivery Rs. {collectiveApprovalPreview.supplier_delivery_fee} +
                      Processing Rs. {collectiveApprovalPreview.buyer_platform_fee}
                    </p>
                    <p className="text-base font-semibold text-[var(--text-primary)]">Preview total: Rs. {collectiveApprovalPreview.total_preview}</p>
                    <p className="text-xs text-amber-600 dark:text-amber-400">
                      This stores your agreement to the quote only. It does not reserve stock or charge your account.
                    </p>
                    <label className="flex items-start gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                      <input type="checkbox" checked={replaceCollectiveConsent}
                        onChange={e=>setReplaceCollectiveConsent(e.target.checked)}/>
                      Replace my earlier approval if the supplier updated the quotation
                    </label>
                    <button type="button" disabled={shoppingBusy}
                      onClick={acceptCollectivePreview}
                      className="landing-gradient-cta rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50 cursor-pointer">
                      Approve Exact Quote (No Payment)
                    </button>
                  </div>
                )}
              </section>
            )}
            {recurringContracts.length>0 && (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-3">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">My Recurring Procurement</h3>
                {recurringContracts.map(contract=>(
                  <div key={contract.id} className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                    <p className="text-xs font-semibold text-[var(--text-primary)]">
                      {contract.contract_code} · {contract.cadence} · {contract.status} · {String(contract.local_run_time).slice(0,5)} PKT
                    </p>
                    <p className="text-xs text-[var(--text-muted)]">
                      Fresh quote and explicit payment approval for every cycle.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {contract.status==='DRAFT' &&
                        <button type="button" disabled={shoppingBusy}
                          onClick={()=>updateRecurringStatus(contract,'ACTIVATE')}
                          className="landing-gradient-cta rounded-xl px-3.5 py-1.5 text-xs font-semibold cursor-pointer">Activate</button>}
                      {contract.status==='ACTIVE' &&
                        <button type="button" disabled={shoppingBusy}
                          onClick={()=>updateRecurringStatus(contract,'PAUSE')}
                          className="miljor-btn-outline rounded-xl px-3 py-1.5 text-xs font-semibold cursor-pointer">Pause</button>}
                      {contract.status==='PAUSED' &&
                        <button type="button" disabled={shoppingBusy}
                          onClick={()=>updateRecurringStatus(contract,'RESUME')}
                          className="miljor-btn-primary rounded-xl px-3 py-1.5 text-xs font-semibold cursor-pointer">Resume</button>}
                      {contract.status!=='CANCELLED' &&
                        <button type="button" disabled={shoppingBusy}
                          onClick={()=>updateRecurringStatus(contract,'CANCEL')}
                          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:border-rose-400/50 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 transition-all cursor-pointer disabled:opacity-40">Cancel Cycles</button>}
                      <button type="button" disabled={shoppingBusy}
                        onClick={()=>previewRecurringCycles(contract.id)}
                        className="miljor-btn-outline rounded-xl px-3 py-1.5 text-xs font-medium cursor-pointer">Preview Schedule</button>
                      {contract.status==='ACTIVE' &&
                        <button type="button" disabled={shoppingBusy}
                          onClick={()=>scheduleRecurringCycles(contract.id)}
                          className="miljor-btn-primary rounded-xl px-3 py-1.5 text-xs font-semibold cursor-pointer">Schedule Cycles</button>}
                      <button type="button" disabled={shoppingBusy}
                        onClick={()=>loadActualRecurringCycles(contract.id)}
                        className="miljor-btn-outline rounded-xl px-3 py-1.5 text-xs font-medium cursor-pointer">View Cycles</button>
                    </div>
                  </div>
                ))}
                {recurringCyclesContract && (
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-semibold text-[var(--text-primary)]">Contract #{recurringCyclesContract} — Saved Cycles</p>
                      <button type="button" className="miljor-btn-outline rounded-xl px-3 py-1 text-xs font-medium cursor-pointer"
                        onClick={()=>{setRecurringCyclesContract(null);setRecurringCycles([]);}}>Close</button>
                    </div>
                    {recurringCycles.length===0 &&
                      <p className="text-xs text-[var(--text-muted)]">No cycles scheduled yet.</p>}
                    {recurringCycles.map(cycle=>(
                      <div key={cycle.id} className="flex flex-wrap justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
                        <div>
                          <p className="text-xs font-semibold text-[var(--text-primary)]">{cycle.cycle_key} · {cycle.status}</p>
                          <p className="text-xs text-[var(--text-muted)]">Due: {String(cycle.due_at_utc)}</p>
                          {cycle.generated_request_id &&
                            <p className="text-xs text-[var(--text-secondary)]">Draft #{cycle.generated_request_id}</p>}
                        </div>
                        {cycle.status==='SCHEDULED' &&
                          <button type="button" disabled={shoppingBusy}
                            onClick={()=>prepareRecurringDraft(recurringCyclesContract,cycle.id)}
                            className="miljor-btn-primary rounded-xl px-3 py-1.5 text-xs font-semibold cursor-pointer">Prepare Draft</button>}
                        <RecurringCycleControls key={`${user.id}:${cycle.id}`} contractId={recurringCyclesContract} cycle={cycle} onChanged={()=>loadActualRecurringCycles(recurringCyclesContract)} />
                      </div>
                    ))}
                    <p className="text-xs text-amber-600 dark:text-amber-400">
                      Scheduling creates no charges. Each cycle requires separate publication and payment approval.
                    </p>
                  </div>
                )}
                {recurringUpcoming && (
                  <div className="rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-3 text-xs space-y-1">
                    <p className="font-semibold text-[var(--text-primary)]">Upcoming Cycles</p>
                    {(recurringUpcoming.upcoming||[]).map(cycle=>(
                      <p key={cycle.cycle_key} className="text-[var(--text-secondary)]">{cycle.local_date} · {cycle.local_run_time} PKT</p>
                    ))}
                  </div>
                )}
              </div>
            )}
            </>)}
            {buyerTab === 'requests' && (
            <div ref={buyerPanelRef} className="space-y-4">
            {compareRequestId && quoteComparison && (
              <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-4" aria-label="Compare supplier quotations">
                <div className="flex justify-between items-center gap-3 border-b border-[var(--border-subtle)] pb-3">
                  <div>
                    <h3 className="text-base font-semibold text-[var(--text-primary)]">Compare Delivered Quotes</h3>
                    <p className="text-xs text-[var(--text-muted)]">
                      Includes supplier delivery fees; MilJor processing fees are calculated at checkout preview.
                    </p>
                  </div>
                  <button type="button" className="miljor-btn-outline rounded-xl px-3 py-1.5 text-xs font-medium cursor-pointer"
                    onClick={()=>{setCompareRequestId(null);setQuoteComparison(null);}}>Close</button>
                </div>
                {quoteComparison.coverage_status &&
                  <p role="alert" className="text-xs text-amber-600 dark:text-amber-400">Comparison incomplete: {quoteComparison.coverage_status}.</p>}
                {(!quoteComparison.options||quoteComparison.options.length===0) &&
                  <p className="text-sm text-[var(--text-muted)]">No complete basket combination available yet.</p>}
                <div className="grid sm:grid-cols-3 gap-3">
                  {[
                    ['Lowest supplier quote',quoteComparison.recommendations?.lowest_supplier_quoted_cost],
                    ['Fastest declared delivery',quoteComparison.recommendations?.fastest_supplier_estimated_delivery],
                    ['Best value · Fewer suppliers',quoteComparison.recommendations?.best_value_transparent_rule]
                  ].map(([title,option])=>(
                    <div key={title} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 space-y-1">
                      <p className="text-xs font-semibold text-[var(--text-secondary)]">{title}</p>
                      {option ? <>
                        <p className="text-base font-semibold text-[var(--text-primary)]">Rs. {option.total_delivered_cost}</p>
                        <p className="text-xs text-[var(--text-muted)]">
                          {option.supplier_count} supplier(s) · {option.estimated_delivery_days} day(s)
                        </p>
                        <p className="text-[11px] text-[var(--text-muted)]">Quotes: {option.quote_ids.join(', ')}</p>
                      </> : <p className="text-xs text-[var(--text-muted)]">No matching basket</p>}
                    </div>
                  ))}
                </div>
                <p className="text-xs text-[var(--text-muted)]">{quoteComparison.best_value_rule}</p>
                {(quoteComparison.options||[]).slice(0,3).map((option,index)=>(
                  <div key={option.quote_ids.join('-')+'-'+index}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-2.5">
                    <div className="flex flex-wrap justify-between gap-2">
                      <p className="text-sm font-semibold text-[var(--text-primary)]">Combination {index+1}</p>
                      <p className="text-sm font-semibold text-[var(--text-primary)]">Rs. {option.total_delivered_cost}</p>
                    </div>
                    <p className="text-xs text-[var(--text-muted)]">
                      Items Rs. {option.item_subtotal} + delivery Rs. {option.delivery_fee_total} (before MilJor processing fee)
                    </p>
                    {(option.lines||[]).map(line=>(
                      <div key={line.request_item_id} className="text-xs border-t border-[var(--border-subtle)] pt-2.5">
                        <p className="font-semibold text-[var(--text-primary)]">
                          {line.supplier_sku_snapshot?.product_title||'Supplier SKU'} · {line.quantity} {line.unit} · Rs. {line.subtotal}
                        </p>
                        <p className="text-[var(--text-muted)]">
                          Quote #{line.quote_id} · Brand: {line.supplier_sku_snapshot?.brand||'Supplier specified'} ·
                          Grade: {line.supplier_sku_snapshot?.quality_grade||'Standard'} ·
                          Pack: {line.supplier_sku_snapshot?.pack_size||'?'} {line.supplier_sku_snapshot?.pack_unit||''}
                        </p>
                        {line.buyer_requirements && (
                          <p className="text-amber-600 dark:text-amber-400">
                            Requested: {line.buyer_requirements}
                          </p>
                        )}
                        <label className="flex items-center gap-2 mt-2 font-medium text-[var(--text-secondary)] cursor-pointer">
                          <input type="checkbox"
                            checked={Boolean(reviewedAwardLines[
                              `${line.quote_id}:${line.request_item_id}:${buyerQuotes.find(q=>Number(q.id)===Number(line.quote_id))?.current_version}`
                            ])}
                            onChange={e=>{
                              const key=`${line.quote_id}:${line.request_item_id}:${buyerQuotes.find(q=>Number(q.id)===Number(line.quote_id))?.current_version}`;
                              setReviewedAwardLines(old=>({...old,[key]:e.target.checked}));
                            }}/>
                          I reviewed this pack, grade, and specification
                        </label>
                      </div>
                    ))}
                    <button type="button" disabled={quoteBusy}
                      onClick={()=>previewSmartAward(option)}
                      className="miljor-btn-primary rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50 cursor-pointer">
                      Review Order Breakdown
                    </button>
                  </div>
                ))}
                {awardPreview && (
                  <section className="rounded-xl border border-[var(--brand-accent)]/40 bg-[var(--bg-surface)] p-4 space-y-2.5" aria-label="Order preview only">
                    <p className="text-sm font-semibold text-[var(--text-primary)]">Order Breakdown — Preview Only</p>
                    <p className="text-xs text-[var(--text-muted)]">{awardPreview.warning}</p>
                    {(awardPreview.groups||[]).map(group=>(
                      <div key={group.supplier_id} className="border-t border-[var(--border-subtle)] pt-2 text-xs">
                        <p className="font-semibold text-[var(--text-primary)]">Supplier #{group.supplier_id} · Quote #{group.quote_id} v{group.version_number}</p>
                        <p className="text-[var(--text-secondary)]">{group.lines?.length} products · Items Rs. {group.item_subtotal} + Delivery Rs. {group.delivery_fee}</p>
                        <p className="font-semibold text-[var(--text-primary)]">Supplier quoted Rs. {group.supplier_quote_total}</p>
                      </div>
                    ))}
                    <p className="text-sm font-semibold text-[var(--text-primary)]">Supplier total: Rs. {awardPreview.supplier_quoted_total}</p>
                    <p className="text-sm font-semibold text-[var(--text-primary)]">MilJor processing fee: Rs. {awardPreview.buyer_platform_fee_total}</p>
                    <p className="text-base font-semibold text-[var(--text-primary)]">Total payable: Rs. {awardPreview.total_payable}</p>
                    <label className="block text-xs font-semibold text-[var(--text-secondary)]">Delivery address or pickup destination
                      <input aria-label="Final award delivery address" value={awardAddress} onChange={event=>{setAwardAddress(event.target.value);setAwardConsent(false);}} className="block w-full p-2.5 mt-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-sm"/>
                    </label>
                    <label className="flex gap-2 text-xs text-[var(--text-secondary)] cursor-pointer"><input type="checkbox" checked={awardConsent} onChange={event=>setAwardConsent(event.target.checked)}/>I approve these specifications and the final payable amount. Payment is a separate step.</label>
                    {shoppingError && <p role="alert" className="text-xs font-medium text-red-500">{shoppingError}</p>}
                    <button type="button" disabled={shoppingBusy||!awardConsent||awardAddress.trim().length<8} onClick={confirmReviewedAward} className="landing-gradient-cta rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50 cursor-pointer">{shoppingBusy ? 'Confirming...' : 'Confirm & Proceed to Checkout'}</button>
                  </section>
                )}
                <div className="space-y-3" aria-label="Product-wise numeric counteroffers">
                  <p className="text-sm font-semibold text-[var(--text-primary)]">Product Counteroffers</p>
                  <label className="flex flex-col gap-1 text-xs font-semibold text-[var(--text-secondary)]">
                    Delivery cluster
                    <select value={deliveryClusterId} onChange={e=>{
                      setDeliveryClusterId(e.target.value);setDeliveryOptionResults({});
                    }} className="p-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-sm">
                      <option value="">Select delivery cluster</option>
                      {deliveryClusters.map(cluster=>(
                        <option key={cluster.id} value={cluster.id}>{cluster.name}</option>
                      ))}
                    </select>
                  </label>
                  {buyerQuotes.filter(q=>q.status==='ACTIVE').map(quote=>(
                    <div key={quote.id} className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] rounded-xl p-4 space-y-3">
                      <p className="text-xs font-semibold text-[var(--text-primary)]">{quote.supplier_name} · Quote #{quote.id} (v{quote.current_version})</p>
                      <div className="space-y-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2 text-[var(--text-secondary)]">
                          <span>Delivery fee: Rs. {quote.delivery_fee} · Lead time: {quote.delivery_lead_days} days</span>
                        </div>
                        {quote.quote_snapshot?.delivery_terms&&<p className="text-[var(--text-muted)]">Supplier-approved {quote.quote_snapshot.delivery_terms.mode} · Rs. {quote.quote_snapshot.delivery_terms.fee} · {quote.quote_snapshot.delivery_terms.pickup_snapshot?.point_name||'saved destination'} · {quote.quote_snapshot.delivery_terms.pickup_snapshot?.address_line}</p>}
                        {deliveryOptionResults[quote.id]&&(
                          <div className="rounded-xl border border-[var(--border-subtle)] p-3 bg-[var(--bg-card)] space-y-2">
                            <p className="font-semibold text-[var(--text-primary)]">Eligible delivery modes</p>
                            <label className="block text-[var(--text-secondary)]">Saved delivery address
                              <select value={chosenAddress} onChange={event=>setChosenAddress(event.target.value)} className="block w-full p-2 mt-1 border border-[var(--border-subtle)] rounded-xl bg-[var(--bg-surface)]">
                                <option value="">Select saved address</option>
                                {deliveryAddresses.map(address => (
                                  <option key={address.id} value={address.id}>
                                    {[
                                      address.society_area,
                                      address.cluster_name || (address.cluster_id ? `Cluster #${address.cluster_id}` : ''),
                                      address.full_address,
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </option>
                                ))}
                              </select>
                            </label>
                            {(deliveryOptionResults[quote.id].eligible_modes||[]).length
                              ?deliveryOptionResults[quote.id].eligible_modes.map(mode=>(
                                <div key={mode.mode} className="flex flex-wrap items-center gap-2">
                                  <span className="font-medium text-[var(--text-primary)]">{mode.label||mode.mode}</span>
                                  {mode.mode==='PICKUP'?(mode.pickup_points||[]).map(point=><button type="button" disabled={quoteBusy} key={point.id} onClick={()=>chooseDelivery(quote,mode.mode,point.id)} className="miljor-btn-outline rounded-xl px-3 py-1 text-xs font-semibold cursor-pointer">Pickup: {point.point_name||point.id} · Rs. {point.handling_fee_pkr}</button>):
                                    <button type="button" disabled={quoteBusy||!chosenAddress} onClick={()=>chooseDelivery(quote,mode.mode)} className="miljor-btn-outline rounded-xl px-3 py-1 text-xs font-semibold cursor-pointer disabled:opacity-40">Select · Rs. {mode.fee_pkr}</button>}
                                </div>
                              ))
                              :<p className="text-[var(--text-muted)]">No eligible modes for this cluster.</p>}
                            {deliveryChoices[quote.id]&&<p className="text-emerald-600 dark:text-emerald-400">Requested {deliveryChoices[quote.id].mode} · Rs. {deliveryChoices[quote.id].fee} · awaiting supplier update</p>}
                          </div>
                        )}
                      </div>
                      {(quote.quote_snapshot?.lines||[]).map(line=>{
                        const already=buyerCounteroffers.some(o=>Number(o.quote_id)===Number(quote.id)&&
                          Number(o.quote_version)===Number(quote.current_version)&&Number(o.request_item_id)===Number(line.request_item_id));
                        return (
                          <label key={line.request_item_id} className="grid sm:grid-cols-2 gap-2 items-center text-xs">
                            <span>{line.snapshot?.product_title||'Selected product'} · Supplier Rs. {line.unit_price} per unit
                              {already&&<span className="ml-2 text-[var(--brand-accent)]">Counteroffer recorded</span>}
                            </span>
                            <input type="number" step="0.01" min="0.01" inputMode="decimal"
                              disabled={quoteBusy||already} placeholder="Your proposed unit price (PKR)"
                              aria-label={`Counteroffer price for product ${line.request_item_id}`}
                              value={counterofferDrafts[quote.id]?.[line.request_item_id]||''}
                              onChange={event=>setCounterofferDrafts(old=>({
                                ...old,[quote.id]:{...(old[quote.id]||{}),[line.request_item_id]:event.target.value}
                              }))}
                              className="p-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"/>
                          </label>
                        );
                      })}
                      <button type="button" disabled={quoteBusy}
                        onClick={()=>submitProductCounteroffers(quote)}
                        className="rounded-lg px-3 py-2 text-xs font-semibold bg-[var(--brand-accent)] text-stone-900 disabled:opacity-40">
                        Submit Selected Product Counteroffers
                      </button>
                    </div>
                  ))}
                  {buyerCounteroffers.length>0&&(
                    <div className="space-y-1 border-t border-[var(--border-subtle)] pt-3">
                      <p className="text-xs font-semibold">Product Counteroffer History</p>
                      {buyerCounteroffers.map(offer=>(
                        <p key={offer.id} className="text-xs text-[var(--text-muted)]">
                          Quote #{offer.quote_id} · Product #{offer.request_item_id} ·
                          Rs. {offer.quoted_unit_price} to Rs. {offer.buyer_proposed_unit_price} · {offer.decision}
                          {offer.supplier_proposed_unit_price&&` · Supplier Rs. ${offer.supplier_proposed_unit_price}`}
                        </p>
                      ))}
                    </div>
                  )}
                  <p className="text-xs text-[var(--text-muted)]">
                    All offers are nonbinding. Supplier must publish a revised quotation and buyer must explicitly approve it.
                  </p>
                </div>
              </section>
            )}
            {selectedQuotesRequest && (
              <div className="rounded-xl border border-[var(--border-subtle)] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-semibold">Supplier Quotations</p>
                  <button type="button" className="text-xs underline"
                    onClick={()=>{setSelectedQuotesRequest(null);setBuyerQuotes([]);}}>Close</button>
                </div>
                {buyerQuotes.length===0 && <p className="text-xs text-[var(--text-muted)]">No quotations received yet.</p>}
                {buyerQuotes.map(quote=>(
                  <article key={quote.id} className="border-t border-[var(--border-subtle)] pt-3">
                    <p className="text-sm font-semibold">{quote.supplier_name} · Version {quote.current_version}</p>
                    <p className="text-xs text-[var(--text-muted)]">{quote.coverage} · {quote.quote_snapshot?.lines?.length||0} lines</p>
                    {(quote.quote_snapshot?.lines||[]).map(line=>(
                      <p key={line.request_item_id} className="text-xs">
                        {line.snapshot?.product_title} · {line.quantity} {line.snapshot?.purchasing_unit}
                        · Rs. {line.subtotal} (Grade: {line.snapshot?.quality_grade||'Supplier-specified'})
                      </p>
                    ))}
                    <p className="text-sm font-semibold mt-1">
                      Items Rs. {quote.items_total} + Delivery Rs. {quote.delivery_fee}
                      = Rs. {quote.quoted_total}
                    </p>
                    <p className="text-xs text-[var(--text-muted)]">Valid until {String(quote.valid_until)}. Supplier quotation excludes MilJor processing fees; final payable amount is calculated only at order acceptance.</p>
                    <button type="button" className="text-xs underline mt-1" disabled={quoteBusy}
                      onClick={()=>viewQuoteHistory(selectedQuotesRequest,quote.id)}>View version history</button>
                  </article>
                ))}
                {quoteHistory && (
                  <div className="rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-3 space-y-2">
                    <div className="flex justify-between items-center">
                      <p className="text-xs font-semibold">Quotation #{quoteHistory.quote_id} history</p>
                      <button type="button" onClick={()=>setQuoteHistory(null)} className="text-xs underline">Close history</button>
                    </div>
                    {(quoteHistory.versions||[]).map(version=>(
                      <p key={version.version_number} className="text-xs">
                        Version {version.version_number} · {version.coverage} · Rs. {version.quoted_total} · Valid until {String(version.valid_until)}
                      </p>
                    ))}
                  </div>
                )}
              </div>
            )}
            {selectedMatchRequest && (
              <div className="rounded-xl border border-[var(--border-subtle)] p-4 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-sm font-semibold">Matching suppliers</p>
                  <button type="button" onClick={()=>{setSelectedMatchRequest(null);setSupplierMatches([]);setSupplierInvitations([]);}}
                    className="text-xs underline">Close</button>
                </div>
                <p className="text-xs text-[var(--text-muted)]">Matches reflect compatible listed items and declared delivery zones. Final stock, specifications and terms will be checked when suppliers submit quotes.</p>
                {supplierMatches.length===0 && <p className="text-sm text-[var(--text-muted)]">No eligible suppliers currently match this request.</p>}
                {supplierMatches.map(supplier=>{
                  const invite=supplierInvitations.find(row=>Number(row.supplier_id)===Number(supplier.supplier_id));
                  return <div key={supplier.supplier_id} className="flex justify-between gap-3 items-center border-t border-[var(--border-subtle)] pt-3">
                    <div>
                      <p className="text-sm font-semibold">{supplier.supplier_name}</p>
                      <p className="text-xs text-[var(--text-muted)]">{supplier.covered_item_count} of {supplier.total_item_count} product lines match</p>
                    </div>
                    <button type="button" disabled={matchingBusy||Boolean(invite)}
                      onClick={()=>inviteSupplier(supplier.supplier_id)}
                      className="px-3 py-2 rounded-lg border border-[var(--border-subtle)] text-xs font-semibold disabled:opacity-50">
                      {invite ? invite.status : 'Invite'}
                    </button>
                  </div>;
                })}
              </div>
            )}
            </div>
            )}
          </section>
        )}

        {user?.role === 'SUPPLIER' && (() => {
          const openRequestsCount = openBuyerRequests.length;
          const groupBidsCount = collectiveSupplierInbox.length;
          const pendingInvitationsCount = supplierInbox.filter(i => i.status === 'INVITED' || i.status === 'INTERESTED').length;
          const openCounteroffersCount = supplierCounteroffers.filter(o => o.decision === 'OPEN').length;
          const activeQuotesCount = mySmartQuotes.filter(q => q.status === 'ACTIVE').length;

          const filteredOpenRequests = openBuyerRequests.filter((reqItem) => {
            if (openReqFilter === 'NOT_QUOTED' && reqItem.already_quoted) return false;
            if (openReqFilter === 'QUOTED' && !reqItem.already_quoted) return false;
            const q = openReqSearch.trim().toLowerCase();
            if (!q) return true;
            const codeMatch = (reqItem.request_code || '').toLowerCase().includes(q);
            const areaMatch = (reqItem.delivery_area || '').toLowerCase().includes(q);
            const itemMatch = (reqItem.items || []).some((it) =>
              (it.family_name || '').toLowerCase().includes(q) ||
              (it.requirements || '').toLowerCase().includes(q)
            );
            return codeMatch || areaMatch || itemMatch;
          });

          const refreshAllSupplierViews = () => {
            refreshOpenRequests();
            refreshCollectiveSellerInbox();
            refreshSupplierInbox();
            refreshSupplierCounteroffers();
            refreshMySmartQuotes();
          };

          const supplierTabs = [
            { id: 'open', label: 'Buyer Requests', count: openRequestsCount + pendingInvitationsCount, icon: Layers },
            { id: 'quotations', label: 'My Quotations', count: mySmartQuotes.length, icon: Tag },
            { id: 'negotiations', label: 'Negotiations & Collectives', count: openCounteroffersCount + groupBidsCount, icon: MessageSquare },
          ];

          return (
            <div className="space-y-5">
              {/* Compact KPI Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {[
                  { label: 'Open Requests', value: openRequestsCount, tab: 'open' },
                  { label: 'Pending Invitations', value: pendingInvitationsCount, tab: 'open' },
                  { label: 'Open Counteroffers', value: openCounteroffersCount, tab: 'negotiations' },
                  { label: 'Active Quotes', value: activeQuotesCount, tab: 'quotations' },
                ].map((kpi) => (
                  <button
                    key={kpi.label}
                    type="button"
                    onClick={() => setSupplierTab(kpi.tab)}
                    className={`rounded-2xl border px-4 py-3 text-left transition-colors cursor-pointer ${
                      supplierTab === kpi.tab
                        ? 'border-[var(--brand-accent)]/50 bg-[var(--bg-surface)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-default)]'
                    }`}
                  >
                    <span className="block text-[11px] font-medium text-[var(--text-muted)]">{kpi.label}</span>
                    <span className="mt-0.5 block text-xl font-semibold tabular-nums text-[var(--text-primary)]">{kpi.value}</span>
                  </button>
                ))}
              </div>

              {/* 5-Tab Navigation Bar */}
              <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
                <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
                  {supplierTabs.map((tab) => {
                    const IconComp = tab.icon;
                    const isActive = supplierTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setSupplierTab(tab.id)}
                        className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-all inline-flex items-center gap-2 leading-none whitespace-nowrap shrink-0 cursor-pointer ${
                          isActive
                            ? 'bg-[var(--brand-accent)] text-[#17332a] shadow-xs'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <IconComp className="w-3.5 h-3.5 shrink-0" />
                        <span>{tab.label}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold tabular-nums leading-none ${
                            isActive
                              ? 'bg-black/15 text-[#17332a]'
                              : 'bg-[var(--bg-elevated)] text-[var(--text-muted)] border border-[var(--border-subtle)]'
                          }`}
                        >
                          {tab.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={refreshAllSupplierViews}
                  disabled={openRequestsLoading}
                  className="miljor-btn-outline rounded-xl px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${openRequestsLoading ? 'animate-spin' : ''}`} />
                  <span className="hidden sm:inline">Refresh</span>
                </button>
              </div>

              {/* TAB 1: OPEN REQUESTS */}
              <div key={supplierTab} className="miljor-tab-panel">
              {supplierTab === 'open' && (
                <section id="supplier-open-requests" aria-label="Open Buyer Requests" className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 sm:p-6 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base sm:text-lg font-semibold text-[var(--text-primary)]">Open Buyer Requests</h2>
                      <p className="text-xs text-[var(--text-secondary)]">Matching your active catalog and delivery coverage</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {[
                        { id: 'ALL', label: 'All' },
                        { id: 'NOT_QUOTED', label: 'Not Quoted' },
                        { id: 'QUOTED', label: 'Already Quoted' },
                      ].map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setOpenReqFilter(f.id)}
                          className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-colors cursor-pointer ${
                            openReqFilter === f.id
                              ? 'bg-[var(--brand-accent)]/15 text-[var(--brand-accent)] border border-[var(--brand-accent)]/40'
                              : 'bg-[var(--bg-card)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {openRequestsError && (
                    <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">{openRequestsError}</p>
                  )}

                  {openRequestsLoading ? (
                    <p className="text-xs text-[var(--text-secondary)] py-4">Loading open buyer requests...</p>
                  ) : !openRequestsMeta.eligible_supplier ? (
                    <div className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs text-[var(--text-secondary)]">
                      Verify your supplier account before viewing or quoting open buyer requests.
                    </div>
                  ) : openRequestsMeta.active_listings_count === 0 ? (
                    <div className="p-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] flex flex-wrap items-center justify-between gap-3">
                      <div className="text-xs space-y-1">
                        <p className="font-semibold text-[var(--text-primary)]">No active catalog listings</p>
                        <p className="text-[var(--text-secondary)]">Activate at least one listing to quote matching buyer requests.</p>
                      </div>
                      <Link to="/supplier/catalog" className="landing-gradient-cta px-4 py-2 rounded-xl text-xs font-semibold">
                        Manage Catalog
                      </Link>
                    </div>
                  ) : (
                    <>
                      {openBuyerRequests.length > 0 && (
                        <div className="relative">
                          <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={openReqSearch}
                            onChange={(e) => setOpenReqSearch(e.target.value)}
                            placeholder="Search by product, request code, or area..."
                            className="w-full pl-9 pr-4 py-2 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--brand-accent)]"
                          />
                        </div>
                      )}

                      {filteredOpenRequests.length === 0 ? (
                        <div className="p-8 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-card)] text-center text-xs text-[var(--text-secondary)]">
                          {openBuyerRequests.length === 0
                            ? 'No matching open buyer requests right now.'
                            : 'No requests match your current search or filter.'}
                        </div>
                      ) : (
                        <div className="space-y-4">
                          {filteredOpenRequests.map((reqItem) => {
                            const draft = supplierQuoteDrafts[reqItem.id] || {};
                            const parsedItemTargets = parseItemTargetNotes(reqItem.notes, reqItem.items, reqItem.target_price_pkr);
                            return (
                              <article
                                key={reqItem.id}
                                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-3.5"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono text-xs font-semibold text-[var(--text-primary)]">{reqItem.request_code}</span>
                                    <span className="text-xs text-[var(--text-secondary)]">· {reqItem.delivery_area}</span>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                                    <span className="px-2.5 py-0.5 rounded-full border miljor-badge-pending tabular-nums">
                                      Quotes: {reqItem.quote_count}
                                    </span>
                                    <span className="px-2.5 py-0.5 rounded-full border font-semibold miljor-badge-pending">
                                      {reqItem.already_quoted ? 'Quoted' : 'Not Quoted'}
                                    </span>
                                  </div>
                                </div>

                                <div className="text-[11px] text-[var(--text-muted)] flex flex-wrap gap-3">
                                  <span>Deadline: {new Date(reqItem.quote_deadline).toLocaleString()}</span>
                                  {reqItem.required_delivery_date && (
                                    <span>Needed by: {new Date(reqItem.required_delivery_date).toLocaleDateString()}</span>
                                  )}
                                  {reqItem.target_price_pkr && (reqItem.items || []).length <= 1 && (
                                    <span className="font-semibold text-[var(--text-primary)]">
                                      Target: PKR {Number(reqItem.target_price_pkr).toLocaleString()}
                                    </span>
                                  )}
                                </div>

                                <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
                                  {(reqItem.items || []).map((item, idx) => {
                                    const row = draft.lines?.[item.id] || {};
                                    const defaultListingId = row.supplier_listing_id || (item.matching_listings?.[0]?.id ? String(item.matching_listings[0].id) : '');
                                    const itemTarget = parsedItemTargets[idx];
                                    return (
                                      <div key={item.id} className="grid sm:grid-cols-3 gap-2.5 items-end text-xs">
                                        <div>
                                          <p className="font-semibold text-[var(--text-primary)]">
                                            {resolveFamilyName(item.family_id, item.family_name)} · {Number(item.quantity)} {item.unit}
                                          </p>
                                          {itemTarget && (
                                            <p className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                                              Target: PKR {Number(itemTarget).toLocaleString()} / {item.unit}
                                            </p>
                                          )}
                                          {item.requirements && (
                                            <p className="text-[11px] text-[var(--text-secondary)]">{item.requirements}</p>
                                          )}
                                        </div>
                                        <label className="font-medium text-[var(--text-secondary)]">
                                          Compatible listing
                                          <select
                                            value={defaultListingId}
                                            onChange={(e) => updateQuoteDraft(reqItem.id, {
                                              lines: { ...(draft.lines || {}), [item.id]: { ...row, supplier_listing_id: e.target.value } },
                                            })}
                                            className="block w-full p-2 mt-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                                          >
                                            {(item.matching_listings || []).map((l) => (
                                              <option key={l.id} value={l.id}>
                                                #{l.id} · {l.spec_title || l.title}{l.purchasing_unit ? ` (${l.purchasing_unit})` : ''}
                                              </option>
                                            ))}
                                          </select>
                                        </label>
                                        <label className="font-medium text-[var(--text-secondary)]">
                                          Unit price (PKR / {item.unit}) · Qty: {Number(item.quantity)} {item.unit}
                                          <input
                                            type="number"
                                            min="0.01"
                                            step="0.01"
                                            placeholder="0.00"
                                            value={row.unit_price || ''}
                                            onChange={(e) => updateQuoteDraft(reqItem.id, {
                                              lines: { ...(draft.lines || {}), [item.id]: { ...row, supplier_listing_id: defaultListingId, unit_price: e.target.value } },
                                            })}
                                            className="block w-full p-2 mt-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] tabular-nums"
                                          />
                                        </label>
                                      </div>
                                    );
                                  })}
                                </div>

                                <div className="grid sm:grid-cols-3 gap-2.5 text-xs pt-1">
                                  <label className="font-medium text-[var(--text-secondary)]">
                                    Delivery fee (PKR)
                                    <input
                                      type="number"
                                      min="0"
                                      step="0.01"
                                      value={draft.delivery_fee ?? '0'}
                                      onChange={(e) => updateQuoteDraft(reqItem.id, { delivery_fee: e.target.value })}
                                      className="block w-full p-2 mt-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] tabular-nums"
                                    />
                                  </label>
                                  <label className="font-medium text-[var(--text-secondary)]">
                                    Lead time (days)
                                    <input
                                      type="number"
                                      min="0"
                                      max="90"
                                      value={draft.delivery_lead_days ?? '1'}
                                      onChange={(e) => updateQuoteDraft(reqItem.id, { delivery_lead_days: e.target.value })}
                                      className="block w-full p-2 mt-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] tabular-nums"
                                    />
                                  </label>
                                  <div className="flex items-end">
                                    <button
                                      type="button"
                                      disabled={quoteBusy}
                                      onClick={() => submitOpenRequestQuote(reqItem)}
                                      className="landing-gradient-cta w-full py-2 px-4 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-50"
                                    >
                                      {reqItem.already_quoted ? 'Update Quotation' : 'Submit Quotation'}
                                    </button>
                                  </div>
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}
                </section>
              )}

              {/* TAB 3: GROUP BIDS */}
              {supplierTab === 'negotiations' && (
                <section id="supplier-collective" aria-label="Collective group supplier bidding" className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 sm:p-6 space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base sm:text-lg font-semibold text-[var(--text-primary)]">Group Bids</h2>
                      <p className="text-xs text-[var(--text-secondary)]">Private collective invitations</p>
                    </div>
                    <button
                      type="button"
                      onClick={refreshCollectiveSellerInbox}
                      className="miljor-btn-outline rounded-xl px-3.5 py-1.5 text-xs font-semibold cursor-pointer"
                    >
                      Refresh
                    </button>
                  </div>

                  {collectiveSupplierInbox.length === 0 ? (
                    <div className="p-8 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-card)] text-center text-xs text-[var(--text-secondary)]">
                      No group bid invitations yet.
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {collectiveSupplierInbox.map((invitation) => {
                        const draft = collectiveSellerDrafts[invitation.group_id] || {};
                        return (
                          <article key={invitation.invitation_id} className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-3.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-sm font-semibold text-[var(--text-primary)]">
                                Group #{invitation.group_id} · {invitation.minimum_buyers} buyers min
                              </span>
                              <span className="text-xs text-[var(--text-muted)]">
                                Deadline: {new Date(invitation.quote_deadline).toLocaleString()}
                              </span>
                            </div>

                            <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
                              {(invitation.items || []).map((item) => {
                                const row = draft.lines?.[item.request_item_id] || {};
                                const listings = collectiveSupplierListings.filter(listing =>
                                  Number(listing.family_id) === Number(item.family_id) &&
                                  String(listing.purchasing_unit).toLowerCase() === String(item.unit).toLowerCase()
                                );
                                const update = (key, value) => updateCollectiveSellerDraft(invitation.group_id, {
                                  lines: { ...(draft.lines || {}), [item.request_item_id]: { ...row, [key]: value } }
                                });
                                return (
                                  <div key={item.request_item_id} className="grid sm:grid-cols-3 gap-2.5 text-xs">
                                    <label className="font-medium text-[var(--text-secondary)]">
                                      {resolveFamilyName(item.family_id, item.family_name)} · {item.unit}
                                      <select
                                        value={row.supplier_listing_id || ''}
                                        onChange={e => update('supplier_listing_id', e.target.value)}
                                        className="block w-full p-2 mt-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                                      >
                                        <option value="">Skip item</option>
                                        {listings.map(listing => (
                                          <option key={listing.id} value={listing.id}>
                                            #{listing.id} · {listing.spec_title || listing.variant_title || listing.family_name || 'Supplier SKU'}
                                          </option>
                                        ))}
                                      </select>
                                    </label>
                                    <label className="font-medium text-[var(--text-secondary)]">
                                      Price per {item.unit} (PKR)
                                      <input
                                        inputMode="decimal"
                                        placeholder="0.00"
                                        value={row.unit_price || ''}
                                        onChange={e => update('unit_price', e.target.value)}
                                        className="block w-full p-2 mt-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] tabular-nums"
                                      />
                                    </label>
                                    <label className="font-medium text-[var(--text-secondary)]">
                                      Min combined qty
                                      <input
                                        inputMode="decimal"
                                        placeholder="e.g. 10"
                                        value={row.min_aggregate_quantity || ''}
                                        onChange={e => update('min_aggregate_quantity', e.target.value)}
                                        className="block w-full p-2 mt-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] tabular-nums"
                                      />
                                    </label>
                                  </div>
                                );
                              })}
                            </div>

                            <div className="grid sm:grid-cols-3 gap-2.5 text-xs items-end">
                              <label className="font-medium text-[var(--text-secondary)]">
                                Delivery per buyer (PKR)
                                <input
                                  inputMode="decimal"
                                  value={draft.delivery_fee_per_buyer ?? '0'}
                                  onChange={e => updateCollectiveSellerDraft(invitation.group_id, { delivery_fee_per_buyer: e.target.value })}
                                  className="block w-full p-2 mt-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] tabular-nums"
                                />
                              </label>
                              <label className="font-medium text-[var(--text-secondary)]">
                                Bid expires
                                <input
                                  type="datetime-local"
                                  value={draft.valid_until || ''}
                                  onChange={e => updateCollectiveSellerDraft(invitation.group_id, { valid_until: e.target.value })}
                                  className="miljor-datetime-input block w-full p-2 mt-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                                />
                              </label>
                              <button
                                type="button"
                                disabled={quoteBusy}
                                onClick={() => submitCollectiveSupplierBid(invitation)}
                                className="landing-gradient-cta w-full py-2 px-4 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-50"
                              >
                                Submit Group Bid
                              </button>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )}
                </section>
              )}

              {/* TAB 1B: DIRECT INVITATIONS */}
              {supplierTab === 'open' && (
                <section id="supplier-invitations" aria-label="Supplier procurement invitations" className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 sm:p-6 space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base sm:text-lg font-semibold text-[var(--text-primary)]">Invitations</h2>
                      <p className="text-xs text-[var(--text-secondary)]">Private buyer invitations</p>
                    </div>
                    <button
                      type="button"
                      onClick={refreshSupplierInbox}
                      className="miljor-btn-outline rounded-xl px-3.5 py-1.5 text-xs font-semibold cursor-pointer"
                    >
                      Refresh
                    </button>
                  </div>

                  {supplierInbox.length === 0 ? (
                    <div className="p-8 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-card)] text-center text-xs text-[var(--text-secondary)]">
                      No procurement invitations yet.
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {supplierInbox.map((invitation) => (
                        <article key={invitation.invitation_id} className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono text-xs font-semibold text-[var(--text-primary)]">{invitation.request_code}</span>
                            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]">
                              {invitation.status}
                            </span>
                          </div>

                          <div className="space-y-1">
                            {(invitation.items || []).map((item, index) => (
                              <p key={index} className="text-xs text-[var(--text-secondary)]">
                                <span className="font-semibold text-[var(--text-primary)]">{resolveFamilyName(item.family_id, item.family_name)}</span>: {item.quantity} {item.unit}
                                {item.requirements ? ` · ${item.requirements}` : ''}
                              </p>
                            ))}
                          </div>

                          {invitation.status === 'INVITED' && (
                            <div className="flex flex-wrap gap-2 pt-1">
                              <button
                                type="button"
                                disabled={matchingBusy}
                                onClick={() => respondInvitation(invitation.invitation_id, 'INTERESTED')}
                                className="miljor-btn-primary text-xs font-semibold rounded-xl px-3.5 py-2 cursor-pointer disabled:opacity-50"
                              >
                                I&apos;m Interested
                              </button>
                              <button
                                type="button"
                                disabled={matchingBusy}
                                onClick={() => respondInvitation(invitation.invitation_id, 'DECLINED')}
                                className="miljor-btn-outline text-xs font-semibold rounded-xl px-3.5 py-2 cursor-pointer disabled:opacity-50"
                              >
                                Decline
                              </button>
                            </div>
                          )}

                          {invitation.status === 'INTERESTED' && (
                            <div className="border-t border-[var(--border-subtle)] pt-3 space-y-3">
                              {(invitation.items || []).map((item) => {
                                const eligible = (invitation.eligible_offers || []).filter(offer => Number(offer.request_item_id) === Number(item.id));
                                const draft = supplierQuoteDrafts[invitation.invitation_id] || {};
                                const line = draft.lines?.[item.id] || {};
                                const selectedListingId = line.supplier_listing_id !== undefined ? line.supplier_listing_id : (eligible[0]?.supplier_listing_id ? String(eligible[0].supplier_listing_id) : '');
                                return (
                                  <div key={item.id} className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                                    <label className="font-medium text-[var(--text-secondary)]">
                                      {resolveFamilyName(item.family_id, item.family_name)} · {Number(item.quantity)} {item.unit}
                                      <select
                                        value={selectedListingId}
                                        onChange={event => updateQuoteDraft(invitation.invitation_id, {
                                          lines: { ...(draft.lines || {}), [item.id]: { ...line, supplier_listing_id: event.target.value } }
                                        })}
                                        className="block w-full mt-1 rounded-xl p-2 border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                                      >
                                        <option value="">Skip item</option>
                                        {eligible.map(offer => (
                                          <option key={offer.supplier_listing_id} value={offer.supplier_listing_id}>
                                            {offer.product_title} · {offer.pack_size}{offer.pack_unit} ({offer.purchasing_unit}) · #{offer.supplier_listing_id}
                                          </option>
                                        ))}
                                      </select>
                                    </label>
                                    <label className="font-medium text-[var(--text-secondary)]">
                                      Price per {item.unit} (PKR) · Qty: {Number(item.quantity)} {item.unit}
                                      <input
                                        inputMode="decimal"
                                        value={line.unit_price || ''}
                                        placeholder="0.00"
                                        onChange={event => updateQuoteDraft(invitation.invitation_id, {
                                          lines: { ...(draft.lines || {}), [item.id]: { ...line, supplier_listing_id: selectedListingId, unit_price: event.target.value } }
                                        })}
                                        className="block w-full mt-1 rounded-xl p-2 border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] tabular-nums"
                                      />
                                    </label>
                                  </div>
                                );
                              })}

                              <div className="space-y-2 text-xs">
                                <button
                                  type="button"
                                  disabled={quoteBusy}
                                  onClick={() => loadSupplierDeliveryChoices(invitation)}
                                  className="miljor-btn-outline rounded-xl px-3 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50"
                                >
                                  Load Delivery Choices
                                </button>
                                {(deliveryChoices['supplier:' + invitation.invitation_id] || []).length > 0 && (
                                  <div className="flex flex-wrap gap-2">
                                    {(deliveryChoices['supplier:' + invitation.invitation_id] || []).map(terms => (
                                      <button
                                        key={terms.quote_code}
                                        type="button"
                                        onClick={() => {
                                          const localTime = new Date(new Date(terms.expires_at).getTime() - new Date(terms.expires_at).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
                                          updateQuoteDraft(invitation.invitation_id, { delivery_quote_code: terms.quote_code, delivery_fee: terms.fee, valid_until: localTime });
                                        }}
                                        className="miljor-btn-outline rounded-xl px-3 py-1.5 text-xs font-medium cursor-pointer"
                                      >
                                        Confirm {terms.mode} · PKR {terms.fee}
                                      </button>
                                    ))}
                                  </div>
                                )}
                                {(supplierQuoteDrafts[invitation.invitation_id] || {}).delivery_quote_code && (
                                  <p className="text-[11px] text-emerald-600 dark:text-emerald-400">Delivery terms selected</p>
                                )}
                              </div>

                              <div className="grid sm:grid-cols-3 gap-2.5 text-xs">
                                <label className="font-medium text-[var(--text-secondary)]">
                                  Delivery fee (PKR)
                                  <input
                                    value={(supplierQuoteDrafts[invitation.invitation_id] || {}).delivery_fee ?? '0'}
                                    onChange={event => updateQuoteDraft(invitation.invitation_id, { delivery_fee: event.target.value })}
                                    className="block w-full mt-1 p-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] tabular-nums"
                                  />
                                </label>
                                <label className="font-medium text-[var(--text-secondary)]">
                                  Lead time (days)
                                  <input
                                    type="number"
                                    min="0"
                                    max="90"
                                    value={(supplierQuoteDrafts[invitation.invitation_id] || {}).delivery_lead_days ?? 2}
                                    onChange={event => updateQuoteDraft(invitation.invitation_id, { delivery_lead_days: event.target.value })}
                                    className="block w-full mt-1 p-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] tabular-nums"
                                  />
                                </label>
                                <label className="font-medium text-[var(--text-secondary)]">
                                  Quote valid until
                                  <input
                                    type="datetime-local"
                                    value={(supplierQuoteDrafts[invitation.invitation_id] || {}).valid_until || ''}
                                    onChange={event => updateQuoteDraft(invitation.invitation_id, { valid_until: event.target.value })}
                                    className="miljor-datetime-input block w-full mt-1 p-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                                  />
                                </label>
                              </div>
                              <button
                                type="button"
                                disabled={quoteBusy}
                                onClick={() => submitSmartSupplierQuote(invitation)}
                                className="landing-gradient-cta rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer disabled:opacity-50"
                              >
                                {quoteBusy ? 'Submitting...' : 'Submit Quotation'}
                              </button>
                            </div>
                          )}
                        </article>
                      ))}
                    </div>
                  )}
                </section>
              )}

              {/* TAB 3B: COUNTEROFFERS */}
              {supplierTab === 'negotiations' && (
                <section id="supplier-counteroffers" aria-label="Product Counteroffers" className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 sm:p-6 space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base sm:text-lg font-semibold text-[var(--text-primary)]">Counteroffers</h2>
                      <p className="text-xs text-[var(--text-secondary)]">Nonbinding until a revised quotation is sent</p>
                    </div>
                    <button
                      type="button"
                      onClick={refreshSupplierCounteroffers}
                      className="miljor-btn-outline rounded-xl px-3.5 py-1.5 text-xs font-semibold cursor-pointer"
                    >
                      Refresh
                    </button>
                  </div>

                  {supplierCounteroffers.length === 0 ? (
                    <div className="p-8 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-card)] text-center text-xs text-[var(--text-secondary)]">
                      No product counteroffers yet.
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {supplierCounteroffers.map((offer) => (
                        <div key={offer.id} className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="space-y-0.5">
                              <p className="text-xs font-semibold text-[var(--text-primary)]">
                                Quote #{offer.quote_id} · {offer.family_name || offer.product_title || `Product #${offer.request_item_id}`}
                              </p>
                              <p className="text-xs text-[var(--text-secondary)] tabular-nums">
                                Your price: PKR {offer.quoted_unit_price} · Buyer offer: <strong className="text-[var(--text-primary)]">PKR {offer.buyer_proposed_unit_price}</strong>
                              </p>
                            </div>
                            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold border miljor-badge-pending">
                              {offer.decision}
                            </span>
                          </div>

                          {offer.decision === 'OPEN' && (
                            <div className="flex flex-wrap items-center gap-2 pt-1">
                              <button
                                type="button"
                                disabled={quoteBusy}
                                onClick={() => respondProductCounteroffer(offer, 'ACCEPT')}
                                className="miljor-btn-primary px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-50"
                              >
                                Accept
                              </button>
                              <button
                                type="button"
                                disabled={quoteBusy}
                                onClick={() => respondProductCounteroffer(offer, 'REJECT')}
                                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:border-rose-400/50 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 transition-all cursor-pointer disabled:opacity-50"
                              >
                                Reject
                              </button>
                              <input
                                type="number"
                                step="0.01"
                                min="0.01"
                                inputMode="decimal"
                                placeholder="New price (PKR)"
                                aria-label={`Supplier counter price for product ${offer.request_item_id}`}
                                value={supplierCounterDrafts[offer.id] || ''}
                                onChange={e => setSupplierCounterDrafts(old => ({ ...old, [offer.id]: e.target.value }))}
                                className="p-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)] tabular-nums w-36"
                              />
                              <button
                                type="button"
                                disabled={quoteBusy || !supplierCounterDrafts[offer.id]}
                                onClick={() => respondProductCounteroffer(offer, 'COUNTER_AGAIN')}
                                className="miljor-btn-outline px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-40"
                              >
                                Counter Again
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}

              {/* TAB 5: MY QUOTATIONS */}
              {supplierTab === 'quotations' && (
                <section aria-label="My Submitted Quotations" className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 sm:p-6 space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base sm:text-lg font-semibold text-[var(--text-primary)]">My Quotations</h2>
                      <p className="text-xs text-[var(--text-secondary)]">Submitted quotes and active versions</p>
                    </div>
                    <button
                      type="button"
                      onClick={refreshMySmartQuotes}
                      className="miljor-btn-outline rounded-xl px-3.5 py-1.5 text-xs font-semibold cursor-pointer"
                    >
                      Refresh
                    </button>
                  </div>

                  {mySmartQuotes.length === 0 ? (
                    <div className="p-8 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-card)] text-center text-xs text-[var(--text-secondary)]">
                      No quotations submitted yet.
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {mySmartQuotes.map((quote) => (
                        <div key={quote.id} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 flex flex-wrap items-center justify-between gap-3">
                          <div className="space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-semibold text-[var(--text-primary)]">Quote #{quote.id}</span>
                              <span className="text-xs text-[var(--text-muted)]">· RFQ #{quote.request_id} · v{quote.current_version}</span>
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold border miljor-badge-pending">
                                {quote.status}
                              </span>
                            </div>
                            <p className="text-xs font-medium text-[var(--text-secondary)] tabular-nums">
                              Total: PKR {Number(quote.quoted_total).toLocaleString()}
                            </p>
                          </div>
                          {quote.status === 'ACTIVE' && (
                            <button
                              type="button"
                              disabled={quoteBusy}
                              onClick={() => withdrawSmartQuote(quote.id)}
                              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:border-rose-400/50 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 transition-all cursor-pointer disabled:opacity-40"
                            >
                              Withdraw
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}
              </div>
            </div>
          );
        })()}

      </div>
    </AppShell>
  );
};
