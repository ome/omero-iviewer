//
// Copyright (C) 2017 University of Dundee & Open Microscopy Environment.
// All rights reserved.
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as
// published by the Free Software Foundation, either version 3 of the
// License, or (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <http://www.gnu.org/licenses/>.
//

// js
import Context from '../app/context';
import {Utils} from '../utils/regions';
import Misc from '../utils/misc';
import Ui from '../utils/ui';
import {sendRequest} from '../viewers/viewer/utils/Net';
import {IVIEWER, TABS} from '../utils/constants';
import {inject,
    customElement,
    bindable,
    BindingEngine} from 'aurelia-framework';
import {
    REGIONS_SET_PROPERTY, REGIONS_SHOW_TAGS, LINK_TAG, EventSubscriber,
    IMAGE_DIMENSION_CHANGE,
    IMAGE_SETTINGS_CHANGE,
    IMAGE_DIMENSION_PLAY
} from '../events/events';

/**
 * Represents the regions list/table in the regions settings/tab
 * @extend {EventSubscriber}
 */
@customElement('regions-list')
@inject(Context, BindingEngine)
export default class RegionsList extends EventSubscriber {
    /**
     * a bound reference to regions_info
     * and its associated change handler
     * @memberof RegionsEdit
     * @type {RegionsInfo}
     */
    @bindable regions_info = null;
    regions_infoChanged(newVal, oldVal) {
        this.waitForRegionsInfoReady();
    }

    sortBy = "id";
    sortAscending = true;

    /**
     * List of visible columns (can include: comments, measurements, roi_tags, theZ, theT, theC)
     * @memberof RegionsList
     * @type {Array<string>}
     */
     visible_columns = ['comments'];

     /**
      * Dict of {roiid:{'tags':['id':1, 'textValue':'myTag']}}
      * Loaded when visible_columns includes "roi_tags"
      * @memberof RegionsList
      * @type {Object}
      */
     roi_tags = {};
     roi_tags_loaded = false;

     /**
      * selected row (id) for multi-selection with shift
      * @memberof RegionsList
      * @type {string}
      */
      selected_row = '';

    /**
     * the list of property observers
     * @memberof RegionsList
     * @type {Array.<Object>}
     */
    observers = [];

    /**
     * the regions info ready observers
     * @memberof RegionsList
     * @type {Object}
     */
    regions_ready_observer = null;

    /**
     * Set this while range slider is sliding to show in UI
     * @memberof RegionsList
     * @type {number}
     */
    temp_sliding_page_number = undefined;

    /**
     * events we subscribe to
     * @memberof RegionsList
     * @type {Array.<string,function>}
     */
    sub_list = [
        [IMAGE_DIMENSION_CHANGE,
            (params={}) => this.changeDimension(params)],
        [IMAGE_SETTINGS_CHANGE,
            (params={}) => this.changeImageSettings(params)],
        [IMAGE_DIMENSION_PLAY,
            (params={}) => this.playImageDimension(params)],
        [LINK_TAG,
            (params={}) => this.handleAddTag(params)],
    ];

    key_actions = [
        { key: 'ArrowDown', func: this.nextShape, ctrl: false},
        { key: 'ArrowUp', func: this.prevShape, ctrl: false},
    ];

    /**
     * @constructor
     * @param {Context} context the application context (injected)
     * @param {BindingEngine} bindingEngine the BindingEngine (injected)
     */
    constructor(context, bindingEngine) {
        super(context.eventbus);
        this.context = context;
        this.bindingEngine = bindingEngine;
    }

    /**
     * Overridden aurelia lifecycle method:
     * called whenever the view is bound within aurelia
     * in other words an 'init' hook that happens before 'attached'
     *
     * @memberof RegionsList
     */
    bind() {
        this.waitForRegionsInfoReady();
    }

    sort(value) {
        this.sortAscending = this.sortBy === value ? !this.sortAscending : true;
        this.sortBy = value;
        this.regions_info.sort_by = value;
        this.regions_info.sort_ascending = this.sortAscending;
    }

    sortCss(sortBy, sortAscending, attrName) {
        if (attrName !== sortBy) return 'sortable';
        return sortAscending ? 'sortable asc' : 'sortable desc';
    }

    /**
     * Gets page count for current plane.
     * Allows view to show page count and automatically binds change in
     * roi_count_on_current_plane
     */
    get pageCount() {
        return Math.ceil(this.regions_info.roi_count_on_current_plane/
                            this.regions_info.roi_page_size)
    }

    /**
     * Makes sure that all regions info data is there
     *
     * @memberof RegionsList
     */
    waitForRegionsInfoReady() {
        if (this.regions_info === null) return;

        let onceReady = () => {
            if (this.regions_info === null) return;
            // register observer
            this.registerObservers();
            // event subscriptions
            this.subscribe();
            // register key listeners
            Ui.registerKeyHandlers(
                this.context, this.key_actions, TABS.ROIS, this);

            // Update visible_columns Z/T/C based on image dims etc.
            let autoColumns = [...this.visible_columns];
            for (let dim of ['Z', 'T', 'C']) {
                if (this.autoShowColumn(dim)) {
                    autoColumns.push('the' + dim);
                } else {
                    autoColumns = autoColumns.filter(col => col !== 'the' + dim);
                }
            }
            this.visible_columns = autoColumns;

            // If roi_tags column is visible, load the ROI tags
            if (this.isColumnVisible("roi_tags")) {
                this.loadRoiTags();
            }
        };

        // tear down old observers
        this.unregisterObservers();
        if (this.regions_info.ready) {
            onceReady();
            return;
        }

        // we are not yet ready, wait for ready via observer
        if (this.regions_ready_observer === null)
            this.regions_ready_observer =
                this.bindingEngine.propertyObserver(
                    this.regions_info, 'ready').subscribe(
                        (newValue, oldValue) => onceReady());
    }

    autoShowColumn(shapeAttribute) {
        // shapeAttribute is one of 'Z', 'T', 'C' - We show column if image dimension is greater than 1
        let dimSize = this.regions_info.image_info.dimensions['max_' + shapeAttribute.toLowerCase()];
        if (dimSize != undefined) {
            return dimSize > 1;
        }
        // For C since it's not in image_info.dimensions, we check the shapes
        if (this.regions_info === null) return false;
        let values = [];
        let attr = 'The' + shapeAttribute;
        this.regions_info.data.forEach((roi, roiId) => {
            roi.shapes.forEach((shape) => {
                if (values.length > 1) {
                    return true;
                }
                if (shape[attr] != undefined) {
                    if (values.length == 0 || shape[attr] != values[0]) {
                        values.push(shape[attr]);
                    }
                }
            });

        });
        return values.length > 1 || values[0] > 0;
    }

    /**
     * Registers property observers
     *
     * @memberof RegionsList
     */
    registerObservers() {
        this.observers.push(
            this.bindingEngine.collectionObserver(
                this.regions_info.selected_shapes).subscribe(
                    (newValue, oldValue) => this.actUponSelectionChange()));
        this.observers.push(
            this.bindingEngine.propertyObserver(
                this.regions_info, 'visibility_toggles').subscribe(
                    (newValue, oldValue) =>
                        $('#shapes_visibility_toggler').prop(
                            'checked', newValue === 0)));
    }

    /**
     * Unregisters the the observers (property and regions info ready)
     *
     * @param {boolean} property_only true if only property observers are cleaned up
     * @memberof RegionsList
     */
    unregisterObservers(property_only = false) {
        this.observers.map((o) => {if (o) o.dispose();});
        this.observers = [];
        if (property_only) return;
        if (this.regions_ready_observer) {
            this.regions_ready_observer.dispose();
            this.regions_ready_observer = null;
        }
        this.key_actions.map(
            (action) => this.context.removeKeyListener(action.key, TABS.ROIS));
    }

    /**
     * Scrolls to selected row
     *
     * @memberof RegionsList
     */
     actUponSelectionChange() {
         if (this.regions_info.selected_shapes.length === 0) return;

         let nrOfSelShapes = this.regions_info.selected_shapes.length;
         let idOflastEntry = this.regions_info.selected_shapes[nrOfSelShapes-1];
         let lastSelShape = this.regions_info.getLastSelectedShape();
         if (lastSelShape === null) return;
         let lastCanEdit =
            this.regions_info.checkShapeForPermission(lastSelShape, "canEdit");

         // exception: mixed permissions - don't scroll for canEdit=false
         if (idOflastEntry !== lastSelShape.shape_id && !lastCanEdit) return;

         Ui.scrollContainer(
             'roi-' + lastSelShape.shape_id, '.regions-table');
     }

    /**
     * Hide/Shows tegions table
     *
     * @memberof RegionsList
     */
    toggleRegionsTable() {
        if ($('.regions-list').is(':visible')) {
            $('.regions-list').hide();
            $('.regions-list-toggler').removeClass('collapse-up');
            $('.regions-list-toggler').addClass('expand-down');
        } else {
            $('.regions-list').show();
            $('.regions-list-toggler').removeClass('expand-down');
            $('.regions-list-toggler').addClass('collapse-up');
        }
    }

    /**
     * Set the pagination number of the ROI table and reload
     *
     * @param {number} zeroBasedPageNumber New page number
     */
    setPage(zeroBasedPageNumber=0) {
        this.temp_sliding_page_number = undefined;
        if (this.regions_info.is_pending) return;

        if (this.regions_info.hasBeenModified()) {
            Ui.showModalMessage(
                "You have unsaved ROI changes. Please Save or Undo " +
                "before going to next page.",
                "OK");
            return false;
        } else {
            return this.regions_info.setPageAndReload(zeroBasedPageNumber);
        }
    }

    /**
     * Listen for Z/T changes and re-load ROIs for the new plane if needed
     *
     * @param {Object} params Event params
     */
    changeDimension(params) {
        if (params.dim === "t" || params.dim == "z") {
            let image_info = this.regions_info.image_info;
            let image_config = this.context.getImageConfig(image_info.config_id);
            let last_plane = image_info.dimensions['max_' + params.dim] - 1;
            let dim_value = image_info.dimensions[params.dim];
            // If movie is playing and we're not on the last plane - ignore
            if (image_config.is_movie_playing && dim_value < last_plane &&
                    this.regions_info.isRoiLoadingPaginatedByPlane()) {
                this.regions_info.resetRegionsInfo();
                return;
            }
            this.requestRoisForNewPlane();
        }
    }

    /**
     * Listen for Z projection changes and re-load ROIs if needed
     * @param {Object} params Event params
     */
    changeImageSettings(params) {
        if (params.projection) {
            this.requestRoisForNewPlane();
        }
    }

    /**
     * Listen for movie 'stop' re-load ROIs if needed
     * @param {Object} params Event params
     */
    playImageDimension(params) {
        if (params.stop) {
            this.requestRoisForNewPlane();
        }
    }

    /**
     * IF we're filtering ROIs by current plane, reload ROIs after
     * resetting page to zero
     */
    requestRoisForNewPlane() {
        if (!this.regions_info.isRoiLoadingPaginatedByPlane()) {
            return;
        }
        // reset page and reload
        this.regions_info.roi_page_number = 0;
        this.regions_info.requestData(true);
    }

    /**
     * Handle change event for input range slider to choose page
     *
     * @param {object} event change event from pagination range input
     */
    handlePageRange(event) {
        let page = parseInt(event.target.value, 10);
        let changed = this.setPage(page);
        if (!changed) {
            // reset slider handle
            event.target.value = this.regions_info.roi_page_number;
        }
    }

    /**
     * Handle change event for input range slider to choose page
     *
     * @param {object} event change event from pagination range input
     */
    handlePageInput(event) {
        let page = parseInt(event.target.value, 10);
        if (isNaN(page)) {
            event.target.value = this.regions_info.roi_page_number + 1;
            return;
        }
        // UI input is 1-based, but we set 0-based
        let changed = this.setPage(page - 1);
        if (!changed) {
            // reset slider handle
            event.target.value = this.regions_info.roi_page_number + 1;
        }
    }

    /**
     * Handle slide event for input range slider to choose page
     *
     * @param {object} event change event from pagination range input
     */
    handlePageRangeSlide(event) {
        let page = parseInt(event.target.value, 10);
        this.temp_sliding_page_number = page;
    }

    /**
     * Select shapes handler
     *
     * @param {number} id the shape id
     * @param {boolean} selected the selected state
     * @param {Event} event the browser's event object
     * @param {boolean} is_rois_row is a roi containing shapes
     * @memberof RegionsList
     */
    selectShape(id, selected, event, is_rois_row=false) {
        if (event.target.tagName.toUpperCase() === 'INPUT' ||
            (is_rois_row &&
                (event.target.className.indexOf("roi_id") !== -1 ||
                event.target.parentNode.className.indexOf("roi_id") !== -1)))
                    return true;

        // see if cmd/ctrl or shift was used (for multiselection)
        let cmdKey = Misc.isApple() ? 'metaKey' : 'ctrlKey';
        let ctrl = typeof event[cmdKey] === 'boolean' && event[cmdKey];
        let shift = event.shiftKey;

        // initialize selection params
        id += '';
        let ids = [id];
        let multipleSelection = ctrl;
        let deselect = multipleSelection && selected;

        // rois rows
        let roi_shapes = [];
        let all_shapes_selected = false;
        if (is_rois_row) {
            let roi = this.regions_info.data.get(parseInt(id));
            if (typeof roi === 'object' && roi.shapes instanceof Map) {
                let selectableShapes = 0;
                let selectedShapes = 0;
                roi.shapes.forEach((s) => {
                    if (!(s.is_new && s.deleted)) {
                        selectableShapes++;
                        if (s.selected) selectedShapes++;
                        roi_shapes.push(s.shape_id);
                    }
                });
                all_shapes_selected = (selectedShapes >= selectableShapes);
            }
            if (multipleSelection && all_shapes_selected) deselect = true;
            else deselect = false;
            ids = roi_shapes;
        }

        if (!is_rois_row && this.selected_row.indexOf(':') !== -1 &&
            this.regions_info.selected_shapes.indexOf(
                this.selected_row) === -1) this.selected_row = '';
        if (shift && this.selected_row !== '' &&
            this.selected_row !== id) {
            deselect = false;
            // gather ids by means of row search
            let start = false;
            ids = [];
            let addRoiShapes = (el) => {
                let subId = el.id.substring("roi-".length);
                if (subId.indexOf(":") === -1) {
                    let roi = this.regions_info.data.get(parseInt(subId));
                    if (typeof roi === 'object' && roi.shapes instanceof Map) {
                        roi.shapes.forEach((s) => {
                            if (!(s.is_new && s.deleted)) ids.push(s.shape_id);
                        });
                    }
                } else ids.push(subId);
            }
            $('.regions-table-row').each((idx, el) => {
                if (el && typeof el.id === 'string' &&
                    el.id.indexOf('roi-') === 0) {
                    if ((el.id === 'roi-' + id) ||
                        (el.id === 'roi-' + this.selected_row)) {
                        addRoiShapes(el);
                        if (!start) start = true
                        else return false;
                    } else if (start) addRoiShapes(el);
                }
            });
        } else {
            let selLen = this.regions_info.selected_shapes.length;
            if (!deselect) this.selected_row = id;
            else if (deselect && this.selected_row === id && selLen > 0) {
                    this.selected_row =
                        this.regions_info.selected_shapes[selLen-1];
                    if (this.selected_row === id && selLen > 1)
                        this.selected_row =
                            this.regions_info.selected_shapes[selLen-2];
            }
        }

        this.context.publish(
           REGIONS_SET_PROPERTY, {
               config_id: this.regions_info.image_info.config_id,
               property: 'selected',
               shapes : ids, clear: !multipleSelection,
               value : !deselect, center : !multipleSelection});
    }

    /**
     * Select shapes for roi
     *
     * @param {number} roi_id the roi id
     * @param {Event} event the browser's event object
     * @memberof RegionsList
     */
    selectShapes(roi_id, event) {
        event.stopPropagation();
        if (event.target.className.indexOf("roi_id") !== -1 ||
            event.target.parentNode.className.indexOf("roi_id") !== -1)
                return true;

        let roi = this.regions_info.data.get(roi_id);
        if (typeof roi === 'undefined') return;

        let ids = [];
        roi.shapes.forEach((s) => ids.push(s.shape_id));
        this.context.publish(
           REGIONS_SET_PROPERTY, {
               config_id: this.regions_info.image_info.config_id,
               property: 'selected',
               shapes : ids, clear: true, value : true, center : true});
    }

    /**
     * ROI visibility toggler
     * Toggles the visibility of ALL shapes in the ROI
     *
     * @param {number} roi_id the roi id
     * @param {Object} event the mouse event object
     * @memberof RegionsList
     */
    toggleRoiVisibility(roi_id, event) {
        event.stopPropagation();
        event.preventDefault();
        let visible = event.target.checked;
        let roi = this.regions_info.data.get(roi_id);
        let shape_ids = [];
        roi.shapes.forEach((s) => {
            if (s.visible !== visible) {
                shape_ids.push(s.shape_id);
            }
        });
        if (shape_ids.length == 0) return;
        this.context.publish(
            REGIONS_SET_PROPERTY, {
                config_id: this.regions_info.image_info.config_id,
                property : "visible",
                shapes : shape_ids,
                value : visible});
        return false;
    }

    /**
     * shape visibility toggler
     *
     * @param {number} id the shape id
     * @param {Object} event the mouse event object
     * @memberof RegionsList
     */
    toggleShapeVisibility(id, event) {
        event.stopPropagation();
        event.preventDefault();
        this.context.publish(
           REGIONS_SET_PROPERTY, {
               config_id: this.regions_info.image_info.config_id,
               property : "visible",
               shapes : [id], value : event.target.checked});
        return false;
    }

    /**
     * Show/Hide shapes within roi
     *
     * @param {number} roi_id the roi id
     * @param {Event} event the browser's event object
     * @memberof RegionsList
     */
    expandOrCollapseRoi(roi_id, event) {
        event.stopPropagation();

        let roi = this.regions_info.data.get(roi_id);
        if (typeof roi === 'undefined') return;
        roi.show = !roi.show;
    }

    /**
     * Show/Hide all shapes
     *
     * @param {Object} event the mouse event object
     * @memberof RegionsList
     */
    toggleAllShapesVisibility(event) {
        // IMPORTANT (and enforced through a template show.bind as well):
        // we cannot have the initial state altered, the method of toggle diffs
        // won't work any more.
        event.stopPropagation();
        let show = event.target.checked;
        if (this.regions_info.number_of_shapes === 0) return;
        let ids = [];
        this.regions_info.data.forEach(
            (roi) =>
                roi.shapes.forEach(
                    (shape) => {
                        if (shape.visible !== show &&
                            !(shape.deleted &&
                            typeof shape.is_new === 'boolean' && shape.is_new))
                                ids.push(shape.shape_id);
                    })
        );
        this.context.publish(
           REGIONS_SET_PROPERTY, {
               config_id: this.regions_info.image_info.config_id,
               property : "visible",
               shapes : ids, value : show});
    }

    /**
     * Toggles visibility of a column
     * Adds column to visible_columns if not present, removes if already present
     *
     * @param {string} which the column name (comments, measurements, roi_tags, theZ, theT, theC)
     * @memberof RegionsList
     */
    showColumn(which) {
        if (typeof which !== 'string' || which.length === 0) return;

        const index = this.visible_columns.indexOf(which);
        if (index > -1) {
            // Remove column - create new array to trigger Aurelia binding update
            this.visible_columns = this.visible_columns.filter(col => col !== which);
        } else {
            // Add column - create new array to trigger Aurelia binding update
            this.visible_columns = [...this.visible_columns, which];
        }

        // Special handling for roi_tags
        if (which === "roi_tags" && index === -1) {
            this.loadRoiTags();
            // Only show ROI Tags dialog if user canAnnotate
            if (this.regions_info.image_info.can_annotate) {
                this.context.publish(REGIONS_SHOW_TAGS, {group_id: this.regions_info.image_info.group_id});
            }
        }
    }

    /**
     * Check if a column is currently visible
     *
     * @param {string} column the column name
     * @return {boolean} true if column is visible
     * @memberof RegionsList
     */
    isColumnVisible(column) {
        return this.visible_columns.indexOf(column) > -1;
    }

    /**
     * Evaluates whether permission(s) are missing for a given shape
     * (Helper method for template only!)
     *
     * @private
     * @param {Object} shape a shape
     * @return {boolean} if true user has full permissions, otherwise not
     * @memberof RegionsList
     */
    hasPermissions(shape) {
        return !(shape && shape.permissions) ||
           (shape.permissions &&
            shape.permissions.canAnnotate &&
            shape.permissions.canEdit &&
            shape.permissions.canDelete);
    }

    /**
     * Overridden aurelia lifecycle method:
     * called whenever the view is unbound within aurelia
     * in other words a 'destruction' hook that happens after 'detached'
     *
     * @memberof RegionsList
     */
    unbind() {
        this.unsubscribe();
        this.unregisterObservers();
    }

    // load Tags for an ROI, or ALL ROIs if roi_id is not provided
    loadRoiTags(roi_ids) {
        if (!roi_ids) {
            roi_ids = [];
            this.regions_info.data.forEach(roi => roi_ids.push(roi.id));
        }

        // show loading spinner for ROI tags
        this.roi_tags_loaded = false;

        // Process ROI IDs in batches to avoid request string being too long
        let batch_size = 200;
        let batch = roi_ids.splice(0, batch_size);
        let remaining = roi_ids.length;

        // on focus, we load existing Tags
        var properties = {
            "server" : this.context.server,
            "uri" : this.context.getPrefixedURI(IVIEWER) +"/link_annotations/?roi=" + batch.join("&roi="),
            "method" : 'GET',
            "headers" : {"X-CSRFToken" : Misc.getCookie("csrftoken")},
            "success": (rsp)=>{
                let rsp_json = JSON.parse(rsp);

                // clear existing tags, create lists...
                batch.forEach(roi_id => {
                    this.roi_tags[roi_id] = [];
                });

                // make an object of eid: experimenter
                var experimenters = rsp_json.experimenters.reduce(function(prev, exp){
                    prev[exp.id + ""] = exp;
                    return prev;
                }, {});

                // Populate experimenters within tags
                // And do other tag marshalling
                rsp_json.data.forEach((tag) => {
                    let roi_id = tag.link.parent.id;
                    tag.owner = experimenters[tag.owner.id];
                    if (tag.link && tag.link.owner) {
                        tag.link.owner = experimenters[tag.link.owner.id];
                    }
                    this.roi_tags[roi_id].push(tag);
                });

                if (remaining > 0) {
                    // Recursively load remaining ROI tags
                    this.loadRoiTags(roi_ids);
                } else {
                    this.roi_tags_loaded = true;
                    // If sortBy is "roitag", we need to trigger re-rendering of the regions list
                    // This only happens when we have multiple pages of ROIs and we move between them
                    // because the regions-list is first rendered BEFORE the ROI Tags are loaded
                    if (this.sortBy === "roitag") {
                        this.sortBy = "id";
                        setTimeout(() => {
                            this.sortBy = "roitag";
                        }, 10);
                    }
                }
            },
        };
        sendRequest(properties);
    }

    // Handle LINK_TAG: link the Tag to the ROIs of the selected shapes
    handleAddTag(params) {
        let roi_ids = new Set();
        let unsaved_rois = false;
        this.regions_info.selected_shapes.forEach((shape_id) => {
            let roi_id = parseInt(String(shape_id).split(':')[0], 10);
            // unsaved ROIs have negative ids and can't be linked yet
            if (roi_id > 0) {
                roi_ids.add(roi_id);
            } else {
                unsaved_rois = true;
            }
        });
        if (unsaved_rois) {
            alert('Unsaved ROIs cannot be Tagged. Please save ROIs before adding Tags.');
        }
        if (roi_ids.size === 0) return;
        roi_ids = Array.from(roi_ids);

        let untaggedRois = roi_ids.filter(roi_id => {
            if (!this.roi_tags[roi_id]) {
                return true;
            }
            return !this.roi_tags[roi_id].some(tag => tag.id === params.tag_id && tag.link.permissions.canDelete);
        });

        // If any of the selected ROIs do not already have this tag, link the tag to those ROIs
        if (untaggedRois.length > 0) {
            let postContent = {
                "annotations" : [params.tag_id],
                "rois" : untaggedRois
            };
            sendRequest({
                "content" : JSON.stringify(postContent),
                "server" : this.context.server,
                "uri" : this.context.getPrefixedURI(IVIEWER) + "/link_annotations/",
                "method" : 'POST',
                "headers" : {"X-CSRFToken" : Misc.getCookie("csrftoken")},
                "jsonp" : false,
                "success": (rsp) => {
                    let rsp_json = JSON.parse(rsp);
                    if (rsp_json.errors && rsp_json.errors.length > 0) {
                        alert('Errors linking tag: ' + rsp_json.errors.join('\n'));
                    }
                    this.loadRoiTags(untaggedRois);
                }
            });
        } else {
            // All selected ROIs already have this tag, so we REMOVE the tag from those ROIs
            let link_ids_to_remove = [];
            let roi_ids_to_reload = [];
            roi_ids.forEach((roi_id) => {
                let tag = this.roi_tags[roi_id].find(tag => tag.id === params.tag_id && tag.link.permissions.canDelete);
                if (tag) {
                    link_ids_to_remove.push(tag.link.id);
                    roi_ids_to_reload.push(roi_id);
                }
            });
            if (link_ids_to_remove.length > 0) {
                this.handleRemoveTag(link_ids_to_remove, roi_ids_to_reload);
            }
        }
    }

    // Handle click on the removeTag button: unlink the Tag from the ROI
    handleRemoveTag(link_ids, roi_ids_to_reload) {
        sendRequest({
            "server" : this.context.server,
            "uri" : this.context.getPrefixedURI(IVIEWER) + `/link_annotations/?link=${link_ids.join('&link=')}`,
            "method" : 'DELETE',
            "headers" : {"X-CSRFToken" : Misc.getCookie("csrftoken")},
            "jsonp" : false,
            "success": (rsp) => {
                let rsp_json = JSON.parse(rsp);
                if (rsp_json.errors && rsp_json.errors.length > 0) {
                    alert('Errors removing link: ' + rsp_json.errors.join('\n'));
                }
                this.loadRoiTags(roi_ids_to_reload);
            }
        });
    }

    /**
     * Selects the previous shape
     *
     * @memberof RegionsEdit
     */
    prevShape(event) {
        return this.incrementShape(event, -1);
    }

    /**
     * Selects the next shape
     *
     * @memberof RegionsEdit
     */
    nextShape(event) {
        return this.incrementShape(event, 1);
    }

    /**
     * Selects the next or previous shape depending on the increment
     *
     * @memberof RegionsEdit
     */
    incrementShape(event, increment) {
        // Z/T slider handle has focus and will handle the event; we ignore it
        if (event?.target?.className.includes("ui-slider-handle")) {
            return;
        }
        if (!this.regions_info.ready) return;
        if (this.regions_info.selected_shapes.length == 0) {
            // No ROIs selected. No action taken. Allow event to bubble up...
            return true;
        }
        let currentIds = this.regions_info.selected_shapes;
        let lastSelected = currentIds[currentIds.length - 1];
        if (increment === -1) {
            lastSelected = currentIds[0];
        }

        // Need to take into account the order of the shapes in view
        // which is dictated by SortValueConverter class in the view layer.
        // So we use the same sorting logic here.
        let sortedRois = Utils.sortRois(
            this.regions_info.data,
            this.regions_info.sort_by,
            this.regions_info.sort_ascending,
            this.roi_tags
        );
        // iterate over sortedRois to get the ids
        let sortedRoiIds = [];
        for (let [id, roi] of sortedRois) {
            // roi.shapes is a Map - get first item
            let firstShape = roi.shapes.entries().next().value;
            sortedRoiIds.push(firstShape[1].shape_id);
        }

        let count = sortedRoiIds.length;
        let currentIndex = sortedRoiIds.indexOf(lastSelected);
        let nextIndex = (currentIndex + increment + count) % count;
        let nextId = sortedRoiIds[nextIndex];
        this.context.publish(
           REGIONS_SET_PROPERTY, {
               config_id: this.regions_info.image_info.config_id,
               property: 'selected',
               shapes : [nextId], clear: true,
               value : true, center : true});
        return false;
    }
}
